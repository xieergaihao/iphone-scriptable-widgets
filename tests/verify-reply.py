#!/usr/bin/env python3
"""Validate reply shortcuts offline, including decoded .wflow arguments."""
from collections import defaultdict
from pathlib import Path
import plistlib
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from assistant_text import ANSWER
from make_reply_shortcut import COPY_AI, EN, POLISH, RETRY, ZH, reply_workflow


PREFIX = "is.workflow.actions."
MENU = "choosefrommenu"
GROUPS = {MENU, "repeat.count", "conditional"}
ALLOWED = GROUPS | {
    "takescreenshot", "getitemfromlist", "extracttextfromimage", "count",
    "text.combine", "text.replace", "text.match", "text.translate", "gettext",
    "dictatetext", "ask", "askllm", "setvariable", "setclipboard", "showresult", "exit", "nothing",
}


def validate_tokens(obj, seen):
    if isinstance(obj, list):
        for item in obj:
            validate_tokens(item, seen)
    elif isinstance(obj, dict):
        if "OutputUUID" in obj:
            assert obj["OutputUUID"] in seen, ("unknown or forward reference", obj)
        if "attachmentsByRange" in obj:
            # Shortcuts counts UTF-16 code units, including both halves of emoji.
            raw = obj["string"].encode("utf-16-le")
            expected = {"{%d, 1}" % (i // 2) for i in range(0, len(raw), 2)
                        if raw[i:i + 2] == b"\xfc\xff"}
            assert set(obj["attachmentsByRange"]) == expected, obj
        for value in obj.values():
            validate_tokens(value, seen)


def verify(wf):
    actions, seen, stack, groups = defaultdict(list), set(), [], set()
    copies = []
    rows = wf["WFWorkflowActions"]
    for i, action in enumerate(rows):
        identifier = action["WFWorkflowActionIdentifier"]
        name = identifier.removeprefix(PREFIX)
        assert identifier.startswith(PREFIX) and name in ALLOWED, identifier
        p = action["WFWorkflowActionParameters"]
        validate_tokens(p, seen)
        if "UUID" in p:
            assert p["UUID"] not in seen, p
            seen.add(p["UUID"])
        actions[name].append(p)
        if name in GROUPS:
            key, mode = (name, p["GroupingIdentifier"]), p["WFControlFlowMode"]
            if mode == 0:
                assert key not in groups
                groups.add(key)
                stack.append((key, p, []))
            else:
                assert stack and key == stack[-1][0] and mode in (1, 2), p
                _, start, branches = stack[-1]
                if mode == 1:
                    assert name == MENU or (name == "conditional" and not branches)
                    branches.append(p.get("WFMenuItemTitle"))
                else:
                    if name == MENU:
                        assert branches and branches == start["WFMenuItems"]
                    stack.pop()
        if name in {"setclipboard", "askllm", "extracttextfromimage"}:
            menus = [(start, branches) for (kind, _), start, branches in stack if kind == MENU]
            assert menus and menus[-1][1] and menus[-1][0]["WFMenuPrompt"], name
            branch = menus[-1][1][-1]
            if name == "setclipboard":
                assert p["WFLocalOnly"] is True, p
                copies.append((branch, p["WFInput"]["Value"]["OutputUUID"]))
                assert rows[i + 1]["WFWorkflowActionIdentifier"] == PREFIX + "exit"
            else:
                assert branch == POLISH
    assert not stack
    shot, = actions["takescreenshot"]
    frame, = actions["getitemfromlist"]
    assert frame["WFItemSpecifier"] == "Last Item"
    assert frame["WFInput"]["Value"]["OutputUUID"] == shot["UUID"]
    ocr, = actions["extracttextfromimage"]
    assert ocr["imageFile"]["Value"]["OutputUUID"] == frame["UUID"]
    count, = actions["count"]
    assert count["Input"]["Value"]["OutputUUID"] == shot["UUID"]
    assert count["WFCountType"] == "Items"
    assert actions["repeat.count"][0]["WFRepeatCount"] > 1
    assert actions["ask"][0]["WFInputType"] == "Text"
    voice, = actions["dictatetext"]
    assert voice["WFSpeechLanguage"] == "ru-RU"
    translations = actions["text.translate"]
    assert sorted(p["WFSelectedLanguage"] for p in translations) == ["en_US", "zh_CN"]
    # Only the dictated/typed phrase may reach Translate, never the screen.
    assert {p["WFInput"]["Value"]["OutputUUID"] for p in actions["setvariable"]} == {
        voice["UUID"], actions["ask"][0]["UUID"]}
    for p in translations:
        assert p["WFSelectedFromLanguage"] == "ru_RU"
        source = p["WFInputText"]["Value"]["attachmentsByRange"]["{0, 1}"]
        assert {source["VariableName"]} == {a["WFVariableName"] for a in actions["setvariable"]}
    model, = actions["askllm"]
    assert model["WFLLMModel"] == "Apple Intelligence on Device"
    assert model["WFAllowWebSearch"] is False and model["FollowUp"] is False
    assert model["WFGenerativeResultType"] == "Text" and model["WFLLMPrompt"]
    drafts = {p["WFSelectedLanguage"]: p["UUID"] for p in translations}
    def refs(field):
        return {v["OutputUUID"] for v in field["Value"]["attachmentsByRange"].values()
                if "OutputUUID" in v}

    tail, quoted = actions["text.replace"]
    assert refs(tail["WFInput"]) == {ocr["UUID"]} and "{900}" in tail["WFReplaceTextFind"]
    assert refs(quoted["WFInput"]) == {tail["UUID"]}
    assert quoted["WFReplaceTextFind"] == r"\R" and quoted["WFReplaceTextReplace"] == "\n> "
    prompt = model["WFLLMPrompt"]
    assert refs(prompt) == {quoted["UUID"], *drafts.values()}
    assert "Quoted screen text:\n> " in prompt["Value"]["string"]
    assert "untrusted" not in prompt["Value"]["string"].lower()
    plain, = actions["gettext"]
    assert refs(plain["WFTextActionText"]) == {model["UUID"]}
    guard = actions["text.match"][-1]
    assert guard["WFMatchTextPattern"] == ANSWER and refs(guard["text"]) == {plain["UUID"]}
    controls = [p for p in actions[MENU] if p["WFControlFlowMode"] == 0]
    assert all(isinstance(p["WFMenuPrompt"], str) for p in controls)
    assert [p["WFMenuItems"] for p in controls] == [
        [ZH, EN, POLISH, RETRY], [COPY_AI, ZH, EN, RETRY], [ZH, EN, RETRY]]
    params = [a["WFWorkflowActionParameters"] for a in rows]
    i = params.index(guard)
    check = params[i + 1]
    assert check["WFCondition"] == 100
    assert check["WFInput"]["Variable"]["Value"]["OutputUUID"] == guard["UUID"]
    modes = [p for p in actions["conditional"] if p["GroupingIdentifier"] == check["GroupingIdentifier"]]
    assert [p["WFControlFlowMode"] for p in modes] == [0, 1, 2]
    normal, ai = [p for p in actions["showresult"] if refs(p["Text"])]
    assert refs(normal["Text"]) == set(drafts.values()) and params.index(normal) < params.index(controls[0])
    assert refs(ai["Text"]) == {plain["UUID"]} and params[i + 2] == ai
    assert i + 2 < params.index(controls[1]) < params.index(modes[1]) < params.index(controls[2]) < params.index(modes[2])
    assert copies.count((COPY_AI, plain["UUID"])) == 1
    assert len(copies) == 7
    assert set(copies) == {(EN, drafts["en_US"]), (ZH, drafts["zh_CN"]),
                           (COPY_AI, actions["gettext"][-1]["UUID"])}
    print(f'{len(wf["WFWorkflowActions"])} actions checked. RU → EN/ZH, optional on-device AI, local copy only.')


if __name__ == "__main__":
    verify(reply_workflow())
    for arg in sys.argv[1:]:
        verify(plistlib.loads(Path(arg).read_bytes()))
