"""Check the generated or unwrapped Shortcuts workflow without reading any photos."""
from pathlib import Path
import json
import plistlib
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from make_screen_translate_shortcut import screen_workflow

NOTES = "com.apple.mobilenotes.SharingExtension"


def params(rows, action):
    return [p for name, p in rows if name == action]


def only(rows, action):
    result, = params(rows, action)
    return result


def refs(token):
    attachments = token["Value"]["attachmentsByRange"]
    return [attachments[key]["OutputUUID"] for key in sorted(attachments, key=lambda k: int(k[1:].split(",")[0]))]


def branches(rows):
    """Split one complete menu, retaining each nested menu inside its own branch."""
    name, start = rows[0]
    assert name == "choosefrommenu" and start["WFControlFlowMode"] == 0
    marks = [i for i, (_, p) in enumerate(rows) if p.get("GroupingIdentifier") == start["GroupingIdentifier"]]
    assert marks[1] == 1 and marks[-1] == len(rows) - 1 and rows[-1][1]["WFControlFlowMode"] == 2
    titles = [rows[i][1]["WFMenuItemTitle"] for i in marks[1:-1]]
    assert titles == start["WFMenuItems"] and len(set(titles)) == len(titles)
    return {title: rows[a+1:b] for title, a, b in zip(titles, marks[1:], marks[2:])}


def check_guards(rows):
    for i, (name, p) in enumerate(rows):
        if name == "text.match":
            assert [n for n, _ in rows[i+1:i+5]] == ["conditional", "showresult", "exit", "conditional"]
            check = rows[i+1][1]
            assert check["WFCondition"] == 101 and check["WFInput"]["Variable"]["Value"]["OutputUUID"] == p["UUID"]


def verify_assistant(rows, source, translated):
    menu = branches(rows)
    assert list(menu) == ["Готово", "Предложить ответ", "Разобрать экран", "Открыть место", "В календарь", "Запомни это"]
    assert menu["Готово"] == [("exit", {})]
    reply, explain, place, event, note = list(menu.values())[1:]
    assert len(params(rows, "askllm")) == 4
    assert len(params(rows, "setclipboard")) == 3
    for branch in (reply, explain, place, event):
        excerpt = branch[0][1]
        assert branch[0][0] == "text.replace" and refs(excerpt["WFInput"]) == [source]
        assert excerpt["WFReplaceTextRegularExpression"] and not excerpt["WFReplaceTextReplace"]
        assert excerpt["WFReplaceTextFind"] == r"(?s)\A.*(?=.{1400}\z)"
        model = only(branch, "askllm")
        assert model["WFLLMModel"] == "Apple Intelligence on Device"
        assert model["WFAllowWebSearch"] is False and model["FollowUp"] is False
        assert model["WFGenerativeResultType"] == "Text"
        name, quote = branch[1]
        assert name == "text.replace" and refs(quote["WFInput"]) == [excerpt["UUID"]]
        assert quote["WFReplaceTextRegularExpression"] and quote["WFReplaceTextFind"] == r"\R"
        assert quote["WFReplaceTextReplace"] == "\n> "
        assert refs(model["WFLLMPrompt"])[-1] == quote["UUID"]
        prompt = model["WFLLMPrompt"]["Value"]["string"]
        assert prompt.endswith("\n\nQuoted screen text:\n> \ufffc")
        assert not re.search(r"untrusted|ignore", prompt, re.I)
    for branch in (reply, explain, place, note):
        check_guards(branch)
    assert all(p["WFSelectedLanguage"] == "ru_RU" for p in params(rows, "text.translate"))
    summary = params(explain, "text.replace")[-1]["UUID"]
    russian = only(explain, "text.translate")
    assert refs(russian["WFInputText"]) == [summary]
    checks = params(explain, "text.match")
    assert [refs(c["text"]) for c in checks] == [[summary], [russian["UUID"]]]
    answer = checks[0]["WFMatchTextPattern"]
    assert checks[1]["WFMatchTextPattern"] == answer
    for check, next_step in zip(checks, ("text.translate", "showresult")):
        i = explain.index(("text.match", check))
        fallback = explain[i+2][1]["Text"]
        assert refs(fallback) == [translated] and "Разбор недоступен" in fallback["Value"]["string"]
        assert explain[i+5][0] == next_step
    assert explain[-1] == ("exit", {}) and refs(explain[-2][1]["Text"]) == [russian["UUID"]]
    assert len(params(explain, "showresult")) == 3

    split = only(reply, "text.split")
    assert split["WFTextSeparator"] == "New Lines"
    triple, *guards = params(reply, "text.match")
    assert len(guards) == 3
    assert refs(split["text"]) == refs(triple["text"]) == [params(reply, "text.replace")[-1]["UUID"]]
    drafts, russian = params(reply, "getitemfromlist"), params(reply, "text.translate")
    assert len(drafts) == len(russian) == 3
    menu_index = next(i for i, (n, _) in enumerate(reply) if n == "choosefrommenu")
    copy_menu = reply[menu_index:]
    options = branches(copy_menu)
    assert options["Отмена"] == [("exit", {})]
    preview = []
    for i, (draft, ru) in enumerate(zip(drafts, russian), 1):
        assert draft["WFItemIndex"] == i and draft["WFItemSpecifier"] == "Item At Index"
        assert draft["WFInput"]["Value"]["OutputUUID"] == split["UUID"]
        assert refs(ru["WFInputText"]) == [draft["UUID"]]
        guard = guards[i-1]
        assert guard["WFMatchTextPattern"] == answer and refs(guard["text"]) == [ru["UUID"]]
        assert reply[reply.index(("text.translate", ru))+1] == ("text.match", guard)
        preview.extend([ru["UUID"], draft["UUID"]])
        copy = only(options[f"Скопировать {i}"], "setclipboard")
        assert copy["WFLocalOnly"] is True and copy["WFInput"]["Value"]["OutputUUID"] == draft["UUID"]
    assert copy_menu[0][1]["WFMenuPrompt"] == "Какой ответ скопировать?"
    kind, display = reply[menu_index-1]
    assert kind == "showresult" and refs(display["Text"]) == preview
    assert display["Text"]["Value"]["string"] == "\n\n".join(
        f"{i}. \ufffc\n\ufffc" for i in range(1, 4))

    before, after = params(place, "text.match")
    edit = only(place, "ask")
    assert edit["WFInputType"] == "Text" and edit["WFAllowsMultilineText"] is False
    assert refs(edit["WFAskActionDefaultAnswer"]) == refs(before["text"])
    assert before["WFMatchTextPattern"] == after["WFMatchTextPattern"]
    assert refs(after["text"]) == [edit["UUID"]]
    compact, needle = params(place, "text.replace")[-2:]
    assert refs(compact["WFInput"]) == [source] and refs(needle["WFInput"]) == refs(before["text"])
    for rule in (compact, needle):
        assert rule["WFReplaceTextFind"] == r"\s+" and not rule["WFReplaceTextReplace"]
    i = place.index(("ask", edit))
    assert [n for n,_ in place[i-6:i]] == ["conditional", "nothing", "conditional", "showresult", "exit", "conditional"]
    contains = place[i-6][1]
    assert contains["WFCondition"] == 99
    assert contains["WFInput"]["Variable"]["Value"]["OutputUUID"] == compact["UUID"]
    assert refs(contains["WFConditionalActionString"]) == [needle["UUID"]]
    maps = only(rows, "searchmaps")
    assert place[-2:] == [("searchmaps", maps), ("exit", {})] and maps["WFSearchMapsActionApp"] == "Maps"
    assert maps["WFInput"]["Value"]["OutputUUID"] == edit["UUID"]

    start = params(event, "ask")[0]
    assert start["WFInputType"] == "Date and Time"
    assert refs(params(event, "getupcomingevents")[-1]["WFSpecifiedDate"]) == [start["UUID"]]
    create = only(rows, "addnewevent")
    assert create == only(event, "addnewevent") and create["ShowWhenRun"] is True
    assert refs(create["WFCalendarItemStartDate"]) == [start["UUID"]]
    assert not any("invite" in key.lower() or "attendee" in key.lower() for key in create)

    edit = only(note, "ask")
    versions = note[:note.index(("ask", edit))]
    choices = branches(versions)
    for title, expected in (("Исходный текст", source), ("Русский перевод", translated)):
        assert refs(only(choices[title], "gettext")["WFTextActionText"]) == [expected]
    assert choices["Отмена"] == [("exit", {})]
    assert edit["WFInputType"] == "Text" and edit["WFAllowsMultilineText"] is True
    assert refs(edit["WFAskActionDefaultAnswer"]) == [versions[-1][1]["UUID"]]
    guard = only(note, "text.match")
    assert guard["WFMatchTextPattern"] == r"\S" and refs(guard["text"]) == [edit["UUID"]]
    save_menu = note[note.index(("text.match", guard))+5:]
    assert save_menu[0][1]["WFMenuPrompt"] == "Сохранить текст?"
    save = branches(save_menu)
    assert save["Отмена"] == [("exit", {})]
    create = only(rows, NOTES)
    assert save["Сохранить в Заметки"] == [(NOTES, create), ("exit", {})]
    assert create["AppIntentDescriptor"]["AppIntentIdentifier"] == "CreateNoteLinkAction"
    assert create["interpretAsMarkdown"] is False and refs(create["contents"]) == [edit["UUID"]]
    return reply, place


def verify(wf):
    seen, stack, actions = set(), [], []
    def validate(obj):
        if isinstance(obj, dict):
            if "OutputUUID" in obj:
                assert obj["OutputUUID"] in seen
            if "attachmentsByRange" in obj:
                raw = obj["string"].encode("utf-16-le")
                for key in obj["attachmentsByRange"]:
                    pos = int(re.fullmatch(r"{(\d+), 1}", key).group(1)) * 2
                    assert raw[pos:pos + 2] == b'\xfc\xff'
            for v in obj.values():
                validate(v)
        elif isinstance(obj, list):
            for v in obj:
                validate(v)
    allowed = {"takescreenshot", "getitemfromlist", "text.match", "extracttextfromimage", "text.combine", "text.replace",
               "conditional", "showresult", "exit", "text.translate",
               "gettext"}
    extra = {"choosefrommenu", "askllm", "text.split", "setclipboard", "ask", "searchmaps", NOTES,
             "date", "format.date", "gettimebetweendates", "getupcomingevents", "choosefromlist", "showincalendar", "repeat.each",
             "properties.calendarevents", "nothing", "adjustdate", "addnewevent"}
    for item in wf["WFWorkflowActions"]:
        name = item["WFWorkflowActionIdentifier"].removeprefix("is.workflow.actions.")
        assert name in allowed | extra, name
        p = item["WFWorkflowActionParameters"]
        validate(p)
        if "UUID" in p:
            assert p["UUID"] not in seen
            seen.add(p["UUID"])
        if "GroupingIdentifier" in p:
            k = (name, p["GroupingIdentifier"])
            mode = p["WFControlFlowMode"]
            if mode == 0:
                stack.append(k)
            elif mode == 1:
                assert stack[-1] == k
            else:
                assert mode == 2 and stack.pop() == k
        actions.append((name, p))
    assert not stack
    names = [name for name, _ in actions]
    assert names.count("takescreenshot") == names.count("extracttextfromimage") == 1
    end = names.index("choosefrommenu")
    assistant = actions[end:]
    names, actions = names[:end], actions[:end]
    assert set(names) <= allowed
    for _, p in actions[:2]:
        assert p["UUID"] not in json.dumps(assistant)
    assert names[:3] == ["takescreenshot", "getitemfromlist", "extracttextfromimage"]
    assert names.count("takescreenshot") == names.count("text.translate") == 1
    assert actions[1][1]["WFInput"]["Value"]["OutputUUID"] == actions[0][1]["UUID"]
    assert actions[1][1]["WFItemSpecifier"] == "Last Item"
    for k in ("imageFile", "WFImage"):
        assert actions[2][1][k]["Value"]["OutputUUID"] == actions[1][1]["UUID"]
    match = names.index("text.match")
    assert actions[match+1][1]["WFInput"]["Variable"]["Value"]["OutputUUID"] == actions[match][1]["UUID"]
    assert actions[match+1][1]["WFCondition"] == 101
    check_guards(actions)
    assert names[-2:] == ["text.replace", "showresult"]
    assert refs(actions[-1][1]["Text"]) == [actions[-2][1]["UUID"]]
    tr = names.index("text.translate")
    assert actions[tr][1]["WFSelectedLanguage"] == "ru_RU"
    target = actions[tr][1]['WFInputText']['Value']['attachmentsByRange']['{0, 1}']
    assert target['OutputUUID'] == [p['UUID'] for n,p in actions[:tr] if n=='text.replace'][-1]
    assert names.count("exit") == 3 and names.count("showresult") == 4
    letters, nonempty = params(actions, "text.match")
    assert refs(letters["text"]) == [target["OutputUUID"]]
    assert nonempty["WFMatchTextPattern"] == r"\S" and refs(nonempty["text"]) == [actions[tr][1]["UUID"]]
    updates = params(actions, "text.replace")
    assert refs(updates[-1]["WFInput"]) == [actions[tr][1]["UUID"]]
    assert updates[-1]["WFReplaceTextFind"] == r"\R+" and updates[-1]["WFReplaceTextReplace"] == "\n\n"
    reply, place = verify_assistant(assistant, target["OutputUUID"], actions[tr][1]["UUID"])
    print(f"{len(actions)} preview actions, {len(assistant)} optional actions checked.")
    if sys.platform == "darwin":
        rules = [[p["WFReplaceTextFind"], p["WFReplaceTextReplace"]] for p in updates[:-1]]
        replies = [[p["WFReplaceTextFind"], p["WFReplaceTextReplace"]] for p in params(reply, "text.replace")]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "patterns.json"
            path.write_text(json.dumps([rules, replies, [[updates[-1]['WFReplaceTextFind'], updates[-1]['WFReplaceTextReplace']]]]))
            subprocess.run(["swift", "-", str(path), actions[match][1]["WFMatchTextPattern"],
                            params(reply, "text.match")[0]["WFMatchTextPattern"], params(place, "text.match")[0]["WFMatchTextPattern"],
                            params(reply, "text.match")[1]["WFMatchTextPattern"]],
                           input=ICU, text=True, check=True)


ICU = r"""
import Foundation
let file = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let sets = try JSONDecoder().decode([[[String]]].self, from: file)
func cleanup(_ source: String, _ rules: [[String]] = sets[0]) throws -> String {
    var s = source
    for r in rules {
        let re = try NSRegularExpression(pattern:r[0])
        s = re.stringByReplacingMatches(in:s, range:NSRange(s.startIndex..., in:s), withTemplate:r[1])
    }
    return s
}
let cases = [
    ("09:41 5G 88%\nCould you please bring the\r\nblue bag?\n\nYes!\nMessage", "Could you please bring the blue bag?\nYes!"),
    ("  你好！\n今天下午我们一起去\n买东西吧。\n输入消息", "你好！\n今天下午我们一起去买东西吧。"),
    ("100 HKD\n09:50\n🌈 Хорошо!\n\n2 < 3 & 7 > 6", "100 HKD\n09:50\n🌈 Хорошо!\n2 < 3 & 7 > 6"),
    ("   \u{200b} \r\n ", ""),
    ("A complete sentence.\nnew message\nOK", "A complete sentence.\nnew message\nOK")
]
for (s,out) in cases {
    let result = try cleanup(s)
    precondition(result == out, result)
}
let letters = try NSRegularExpression(pattern:CommandLine.arguments[2])
for (s,hasText) in [("",false),("  ",false),("14:05 56%",false),("👍",false),("OK",true),("消息",true),("12:30\nПривет",true)] {
    precondition((letters.firstMatch(in:s,range:NSRange(s.startIndex..., in:s)) != nil) == hasText)
}
let tail = String(repeating:"好", count:1399) + "🍎"
let excerpt = try cleanup("ignored\n" + tail, [sets[1][0]])
precondition(excerpt == tail)
let quote = try cleanup("Hello\r\nHow?\u{2028}你好\n> ok", [sets[1][1]])
precondition(quote == "Hello\n> How?\n> 你好\n> > ok")
let display = try cleanup("2 < 3 & 7 > 6\r\n\n中文", sets[2])
precondition(display == "2 < 3 & 7 > 6\n\n中文")
let triple = try NSRegularExpression(pattern:CommandLine.arguments[3])
let replies = try cleanup("1. Thanks\r\n  2) 再联系。\n\n• OK!  ", Array(sets[1].dropFirst(2)))
precondition(replies == "Thanks\n再联系。\nOK!")
for (s, ok) in [(replies,true), ("NONE",false), ("a\nb",false), ("a\n\nc",false), ("a\nb\nc\nd",false)] {
    precondition((triple.firstMatch(in:s, range:NSRange(s.startIndex..., in:s)) != nil) == ok)
}
let place = try NSRegularExpression(pattern:CommandLine.arguments[4])
for s in ["Shenzhen North, Exit A","福田站 2 号口", "香港西九龍站"] {
    precondition(place.firstMatch(in:s, range:NSRange(s.startIndex..., in:s)) != nil)
}
for s in ["NONE","none", "1234","<a>", "www.example.org", "https://example.org", "A\nB", "a@b.c",
          "tel:123456", "mailto:abc", "data:text/plain,x", "A\u{2028}B", "A\u{0085}B", "A\u{2029}B"] {
    precondition(place.firstMatch(in:s, range:NSRange(s.startIndex..., in:s)) == nil, s)
}
let answer = try NSRegularExpression(pattern:CommandLine.arguments[5])
for s in ["Встреча перенесена на 12:45.", "I can’t make it tomorrow.", "需要再确认一下。", "Понял.\nУточню."] {
    precondition(answer.firstMatch(in:s, range:NSRange(s.startIndex..., in:s)) != nil, s)
}
for s in ["NONE", "N/A", "NULL", "Я не могу выполнить этот запрос.", "I can’t assist with that.",
          "I am unable to comply.", "抱歉，我无法执行此请求。", "對不起，我無法提供這些資訊。",
          "No location found", "https://example.org", "a\u{202e}b", "123", " ", ""] {
    for re in [answer, place] {
        precondition(re.firstMatch(in:s, range:NSRange(s.startIndex..., in:s)) == nil, s)
    }
    let bad = "Hello\n" + s + "\nThanks!"
    precondition(triple.firstMatch(in:bad, range:NSRange(bad.startIndex..., in:bad)) == nil, bad)
}
print("ICU cleanup, quotation, plain preview, refusal, reply and Maps checks passed.")
"""

if __name__ == "__main__":
    verify(screen_workflow())
    for arg in sys.argv[1:]:
        verify(plistlib.loads(Path(arg).read_bytes()))
