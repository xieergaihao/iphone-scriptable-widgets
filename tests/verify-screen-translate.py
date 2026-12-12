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
    allowed = {"takescreenshot", "extracttextfromimage", "text.combine", "text.split", "text.replace",
               "text.match", "conditional", "showresult", "exit", "repeat.each", "text.translate",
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
    assert names[:2] == ["takescreenshot", "extracttextfromimage"]
    assert names.count("takescreenshot") == names.count("text.translate") == 1
    assert actions[1][1]["imageFile"]["Value"]["OutputUUID"] == actions[0][1]["UUID"]
    assert names[-3:] == ["gettext", "getrichtextfromhtml", "previewdocument"]
    assert actions[-1][1]["WFQuickLookActionFullScreen"]
    assert actions[-1][1]["WFInput"]["Value"]["OutputUUID"] == actions[-2][1]["UUID"]
    assert actions[-2][1]["WFHTML"]["Value"]["OutputUUID"] == actions[-3][1]["UUID"]
    assert "22pt" in actions[-3][1]["WFTextActionText"]["Value"]["string"]
    tr = names.index("text.translate")
    assert actions[tr][1]["WFSelectedLanguage"] == "ru_RU"
    assert names.index("repeat.each") < tr < len(names)-1-names[::-1].index("repeat.each")
    assert names.count("exit") == names.count("showresult") == 3
    updates = [p for name,p in actions if name == "text.replace"]
    assert [(p["WFReplaceTextFind"],p["WFReplaceTextReplace"]) for p in updates[-4:-1]] == [
        ("&","&amp;"), ("<","&lt;"), (">","&gt;")]
    assert updates[-1]["WFReplaceTextReplace"] == "</p><p>"
    print(f"{len(actions)} actions checked. Current screen, Russian, escaped rich text, no clipboard or file actions.")
    if sys.platform == "darwin":
        rules = [[p["WFReplaceTextFind"], p["WFReplaceTextReplace"]] for p in updates[:-4]]
        foreign = actions[names.index("text.match")][1]["WFMatchTextPattern"]
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "patterns.json"
            path.write_text(json.dumps(rules))
            subprocess.run(["swift", "-", str(path), foreign], input=ICU, text=True, check=True)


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
let re = try NSRegularExpression(pattern: CommandLine.arguments[2])
for (s, expected) in [("Спасибо! 👌",false),("21:00",false),("Hello",true),("你好",true),("こんにちは",true)] {
    precondition((re.firstMatch(in:s,range:NSRange(s.startIndex...,in:s)) != nil) == expected)
}
print("ICU cleanup and language routing passed.")
"""

if __name__ == "__main__":
    verify(screen_workflow())
    for arg in sys.argv[1:]:
        verify(plistlib.loads(Path(arg).read_bytes()))
