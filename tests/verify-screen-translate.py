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
               "gettext", "getrichtextfromhtml", "previewdocument"}
    for item in wf["WFWorkflowActions"]:
        name = item["WFWorkflowActionIdentifier"].removeprefix("is.workflow.actions.")
        assert name in allowed, name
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
    assert names[:3] == ["takescreenshot", "getitemfromlist", "extracttextfromimage"]
    assert names.count("takescreenshot") == names.count("text.translate") == 1
    assert actions[1][1]["WFInput"]["Value"]["OutputUUID"] == actions[0][1]["UUID"]
    assert actions[1][1]["WFItemSpecifier"] == "Last Item"
    for k in ("imageFile", "WFImage"):
        assert actions[2][1][k]["Value"]["OutputUUID"] == actions[1][1]["UUID"]
    match = names.index("text.match")
    assert actions[match+1][1]["WFInput"]["Variable"]["Value"]["OutputUUID"] == actions[match][1]["UUID"]
    assert actions[match+1][1]["WFCondition"] == 101
    assert names[-3:] == ["gettext", "getrichtextfromhtml", "previewdocument"]
    assert actions[-1][1]["WFQuickLookActionFullScreen"]
    assert actions[-1][1]["WFInput"]["Value"]["OutputUUID"] == actions[-2][1]["UUID"]
    assert actions[-2][1]["WFHTML"]["Value"]["OutputUUID"] == actions[-3][1]["UUID"]
    style = actions[-3][1]["WFTextActionText"]["Value"]["string"]
    assert "font-size:36pt" in style and "margin:0 24pt 19pt" in style
    tr = names.index("text.translate")
    assert actions[tr][1]["WFSelectedLanguage"] == "ru_RU"
    target = actions[tr][1]['WFInputText']['Value']['attachmentsByRange']['{0, 1}']
    assert target['OutputUUID'] == [p['UUID'] for n,p in actions[:tr] if n=='text.replace'][-1]
    assert names.count("exit") == names.count("showresult") == 3
    updates = [p for name,p in actions if name == "text.replace"]
    assert [(p["WFReplaceTextFind"],p["WFReplaceTextReplace"]) for p in updates[-4:-1]] == [
        ("&","&amp;"), ("<","&lt;"), (">","&gt;")]
    assert updates[-1]["WFReplaceTextReplace"] == "</p><p>"
    print(f"{len(actions)} actions checked. Current screen, Russian, escaped rich text, no clipboard or file actions.")
    if sys.platform == "darwin":
        rules = [[p["WFReplaceTextFind"], p["WFReplaceTextReplace"]] for p in updates[:-4]]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "patterns.json"
            path.write_text(json.dumps(rules))
            subprocess.run(["swift", "-", str(path), actions[match][1]["WFMatchTextPattern"]], input=ICU, text=True, check=True)


ICU = r"""
import Foundation
let file = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
let rules = try JSONDecoder().decode([[String]].self, from: file)
func cleanup(_ source: String) throws -> String {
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
print("ICU cleanup passed.")
"""

if __name__ == "__main__":
    verify(screen_workflow())
    for arg in sys.argv[1:]:
        verify(plistlib.loads(Path(arg).read_bytes()))
