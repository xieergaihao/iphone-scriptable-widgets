"""Check the calendar branch with synthetic OCR only. No access to Calendar."""
from pathlib import Path
import json
import plistlib
import re
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from make_clock_shortcuts import U, ref
from screen_calendar import calendar_actions, LINE, PREFIX


source = U()
actions = calendar_actions(ref(source, "Text from Image"))
assert plistlib.loads(plistlib.dumps(actions, fmt=plistlib.FMT_BINARY)) == actions
seen, stack, names = {source}, [], []
for item in actions:
    name = item["WFWorkflowActionIdentifier"].removeprefix(PREFIX)
    names.append(name)
    p = item["WFWorkflowActionParameters"]
    assert set(re.findall(r'"OutputUUID": "([^"]+)"', json.dumps(p))) <= seen
    if "UUID" in p:
        assert p["UUID"] not in seen
        seen.add(p["UUID"])
    if "GroupingIdentifier" in p:
        key = name, p["GroupingIdentifier"]
        mode = p["WFControlFlowMode"]
        if mode == 0:
            stack.append(key)
        elif mode == 1:
            assert stack[-1] == key
        else:
            assert mode == 2 and stack.pop() == key
    if name == "choosefrommenu" and p["WFControlFlowMode"] == 0:
        prompt = p["WFMenuPrompt"]
        if isinstance(prompt, dict):
            refs = list(prompt["Value"]["attachmentsByRange"].values())
            assert len(refs) == 1 and refs[0]["OutputName"] == "Formatted Date"
        else:
            assert prompt == "В этот день уже есть события"
    if name == "askllm":
        assert p["WFLLMModel"] == "Apple Intelligence on Device" and not p["WFAllowWebSearch"]
    if name == "getupcomingevents":
        assert p["WFDateSpecifier"] == "Specified Day" and p["WFSpecifiedDate"]
    if name == "addnewevent":
        assert not stack and p["ShowWhenRun"] is True
        assert not any("invite" in k.lower() or "attendee" in k.lower() for k in p)
assert not stack
assert names.count("addnewevent") == 1 and names[-2:] == ["addnewevent", "exit"]
assert names.index("ask") < names.index("getupcomingevents") < names.index("repeat.each")
assert names.count("getupcomingevents") == 2 and names.count("showincalendar") == 3
assert all(names[i + 1] == "exit" for i, name in enumerate(names) if name == "showincalendar")
assert not {"removeevents", "editcalendarevent", "sendmessage", "downloadurl"} & set(names)

if sys.platform == "darwin":
    subprocess.run(["swift", "-", LINE], input=r'''
import Foundation
let rule = try NSRegularExpression(pattern: CommandLine.arguments[1])
for input in ["NEW|2026-12-14 19:00|晚餐|Quarry Bay", "MOVE|2026-12-15 15:45|Кофе|"] {
    let range = NSRange(input.startIndex..., in: input)
    precondition(rule.numberOfMatches(in: input, range: range) == 1)
    for (index, expected) in input.components(separatedBy: "|").enumerated() {
        let field = rule.stringByReplacingMatches(in: input, range: range, withTemplate: "$" + String(index + 1))
        precondition(field == expected)
    }
}
for input in ["NONE", "NEW|2026-12-13|Lunch|", "MOVE|2026-12-13 25:30|Coffee|",
              "NEW|2026-12-15 09:30|Coffee|\nNEW|2026-12-16 11:30|Meet|"] {
    precondition(rule.firstMatch(in: input, range: NSRange(input.startIndex..., in: input)) == nil)
}
''', text=True, check=True)
print(f"{len(actions)} calendar actions checked. All edits require user interaction.")
