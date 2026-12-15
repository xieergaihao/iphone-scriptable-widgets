#!/usr/bin/env python3
"""Offline QA Alarm regression test. Simulates the emitted actions without opening Clock.

Run python3 tests/verify-alarm.py. Optionally pass an already decoded plist to
check the actual signed workflow's payload as well. This does not emulate SiriKit
permissions or establish compatibility with an individual iOS release.
"""
import os
import plistlib
import re
import runpy
import sys
from datetime import time
from pathlib import Path

ROOT = Path(os.environ.get("WIDGETS_SRC", Path(__file__).resolve().parents[1]))
CLOCK = "com.apple.mobiletimer-framework.MobileTimerIntents.MT"
# Find Alarms is a query on an entity. Its workflow ID is not the App Intent ID.
CLOCK_DESCRIPTORS = {
    CLOCK + "GetAlarmsIntent": "AlarmEntity",
    CLOCK + "ToggleAlarmIntent": "ToggleAlarmIntent",
    CLOCK + "CreateAlarmIntent": "CreateAlarmIntent",
}
LABEL = "Будильник"
CUSTOM = "Другое…"


def alarm(at="08:40", enabled=False, repeats=False, label=LABEL):
    t = time.fromisoformat(at)
    return dict(hours=t.hour, minutes=t.minute, label=label, enabled=enabled, repeats=repeats)


def simulate(actions, alarms, choice="08:40", custom=None, *, bad_format=None):
    """Resolve action outputs, control-flow groups and Clock changes in memory."""
    outputs, variables, changes, groups = {}, {}, [], {}
    steps = [(a["WFWorkflowActionIdentifier"], a["WFWorkflowActionParameters"]) for a in actions]
    repeat_id = picker_id = formatted_id = None
    rejection = None
    for i, (action, p) in enumerate(steps):
        if action.startswith(CLOCK):
            desc = p["AppIntentDescriptor"]
            assert desc["BundleIdentifier"] == "com.apple.clock"
            expected = CLOCK_DESCRIPTORS[action]
            assert desc["AppIntentIdentifier"] == expected, (action, desc["AppIntentIdentifier"], expected)
        if "GroupingIdentifier" in p:
            groups.setdefault(p["GroupingIdentifier"], []).append(i)

    def resolve(token):
        if not isinstance(token, dict):
            return token
        v = token["Value"]
        if token["WFSerializationType"] == "WFTextTokenString":
            if not v.get("attachmentsByRange"):
                return v["string"]
            assert v["string"] == "\ufffc"
            return outputs[v["attachmentsByRange"]["{0, 1}"]["OutputUUID"]]
        assert token["WFSerializationType"] == "WFTextTokenAttachment"
        if v["Type"] == "ActionOutput":
            assert (v["OutputName"] == "Repeat Item") == (v["OutputUUID"] == repeat_id)
            obj = outputs[v["OutputUUID"]]
        else:
            assert v["Type"] == "Variable" and v["VariableName"] != "Repeat Item"
            obj = variables.get(v["VariableName"])
        for prop in v.get("Aggrandizements", []):
            if prop["Type"] == "WFPropertyVariableAggrandizement":
                key = prop["PropertyUserInfo"]["WFLinkEntityContentPropertyUserInfoPropertyIdentifier"]
                assert key == prop["PropertyName"]
                obj = obj[key]
            else:
                assert prop["CoercionItemClass"] == "WFNumberContentItem"
                obj = int(obj)
        return obj

    pc, result = 0, None
    while pc < len(steps):
        action, p = steps[pc]
        pc += 1
        op = action.removeprefix("is.workflow.actions.")
        group = groups.get(p.get("GroupingIdentifier"))
        mode = p.get("WFControlFlowMode")
        if op == "choosefrommenu":
            if mode == 0:
                assert choice in p["WFMenuItems"]
                pc = next(i for i in group if steps[i][1].get("WFMenuItemTitle") == choice) + 1
            elif mode == 1:
                pc = group[-1]
        elif op == "gettext":
            result = resolve(p["WFTextActionText"])
        elif op == "ask":
            assert p["WFInputType"] == "Time"
            picker_id = p["UUID"]
            if custom is None:  # Cancel the time picker.
                return changes
            result = time.fromisoformat(custom)
        elif op == "format.date":
            assert p["WFDateFormatStyle"] == "Custom" and p["WFDateFormat"] == "HH:mm"
            assert p["WFLocale"] == "en_US_POSIX"
            # Native Format Date needs a date text field. A bare attachment
            # resolved in this simulator but left Shortcuts with an empty date.
            date = p["WFDate"]
            assert date["WFSerializationType"] == "WFTextTokenString", date
            assert picker_id and date["Value"]["string"] == "\ufffc"
            assert date["Value"]["attachmentsByRange"] == {"{0, 1}": {
                "Type": "ActionOutput", "OutputName": "Provided Input", "OutputUUID": picker_id}}, date
            formatted_id = p["UUID"]
            result = resolve(date).strftime("%H:%M") if bad_format is None else bad_format
        elif op == "text.match":
            assert formatted_id and p["WFMatchTextCaseSensitive"]
            assert p["text"]["Value"]["attachmentsByRange"]["{0, 1}"]["OutputUUID"] == formatted_id
            result = re.search(p["WFMatchTextPattern"].replace(r"\z", r"\Z"), resolve(p["text"]))
        elif op == "showresult":
            rejection = resolve(p["Text"])
        elif op == "text.split":
            assert bad_format is None, "Invalid picker output reached the alarm lookup"
            assert p["WFTextSeparator"] == "Custom"
            result = resolve(p["text"]).split(p["WFTextCustomSeparator"])
        elif op == "getitemfromlist":
            result = resolve(p["WFInput"])[{"First Item": 0, "Last Item": -1}[p["WFItemSpecifier"]]]
        elif op == CLOCK + "GetAlarmsIntent":
            assert p["WFContentItemInputParameter"] == "Library" and not p.get("WFContentItemLimitEnabled")
            filt = p["WFContentItemFilter"]["Value"]
            assert filt["WFActionParameterFilterPrefix"] == 1  # all predicates
            result = alarms[:]
            for row in filt["WFActionParameterFilterTemplates"]:
                assert row["Operator"] == 4
                key, values = row["Property"], row["Values"]
                value = resolve(values["String"]) if key == "label" else int(resolve(values["Number"]))
                result = [a for a in result if a[key] == value]
        elif op == "repeat.each":
            if mode == 0:
                repeat_id = p["UUID"]
                assert repeat_id and repeat_id not in outputs
                items = iter(resolve(p["WFInput"]))
            item = next(items, None)
            if item is not None:
                outputs[repeat_id] = item
                pc = group[0] + 1
            else:
                outputs.pop(repeat_id, None)
                repeat_id = None
                pc = group[-1] + 1
            continue  # The loop's UUID carries the current alarm, not the list.
        elif op == "conditional":
            if mode == 0:
                value = resolve(p["WFInput"]["Variable"])
                op_id = p["WFCondition"]
                assert op_id in (4, 100, 101)
                passes = value == p["WFNumberValue"] if op_id == 4 else (value is not None) == (op_id == 100)
                if not passes:
                    pc = group[1] + 1
            elif mode == 1:
                pc = group[-1] + 1
        elif op == "setvariable":
            variables[p["WFVariableName"]] = resolve(p["WFInput"])
        elif op == "nothing":
            result = None
        elif op == "exit":
            break
        elif op == CLOCK + "ToggleAlarmIntent":
            assert p["operation"] == "turn" and p["state"] is True
            resolve(p["alarm"])["enabled"] = True
            changes.append("enable")
        elif op == CLOCK + "CreateAlarmIntent":
            assert not p.get("repeats")
            alarms.append(alarm(resolve(p["dateComponents"]), enabled=True, label=resolve(p["name"])))
            changes.append("create")
        else:
            raise AssertionError("Unexpected action: " + action)
        if "UUID" in p:
            outputs[p["UUID"]] = result
    if bad_format is not None:
        assert rejection == "Время не распознано. Будильник не изменён."
    else:
        assert rejection is None
    return changes


def check(workflow):
    actions = workflow["WFWorkflowActions"]
    choices = actions[0]["WFWorkflowActionParameters"]["WFMenuItems"]
    assert "08:40" in choices and CUSTOM in choices
    presets = [(s, None) for s in choices if s != CUSTOM]
    picker = [(CUSTOM, f"{h:02d}:{m:02d}") for h in range(24) for m in range(60)]
    for choice, custom in presets + picker:
        at = custom or choice
        alarms = []
        assert simulate(actions, alarms, choice, custom) == ["create"]
        assert alarms == [alarm(at, enabled=True)]
        assert simulate(actions, alarms, choice, custom) == []
        alarms[0]["enabled"] = False
        assert simulate(actions, alarms, choice, custom) == ["enable"]
        assert alarms == [alarm(at, enabled=True)]

    alarms = [alarm("07:23"), alarm("07:23"), alarm("07:24")]
    assert simulate(actions, alarms, CUSTOM) == []
    for malformed in ("", "7:23", "24:00", "07:60", "07:23 PM", "07:23\n", "2026-12-15 07:23"):
        assert simulate(actions, alarms, CUSTOM, "07:23", bad_format=malformed) == []
    assert alarms == [alarm("07:23"), alarm("07:23"), alarm("07:24")]
    assert simulate(actions, alarms, CUSTOM, "07:23") == ["enable"]
    assert simulate(actions, alarms, CUSTOM, "07:23") == []
    assert len(alarms) == 3 and sum(a["enabled"] for a in alarms[:2]) == 1
    assert alarms[2] == alarm("07:24")

    for i in range(3):
        alarms = [alarm(enabled=j == i) for j in range(3)]
        assert simulate(actions, alarms) == []
    alarms = [alarm(), alarm()]
    assert simulate(actions, alarms) == ["enable"]
    assert len(alarms) == 2 and sum(a["enabled"] for a in alarms) == 1
    assert simulate(actions, alarms, CUSTOM, "08:40") == []

    others = [alarm("08:41"), alarm("09:40"), alarm(label="Другое"),
              alarm(repeats=True), alarm(repeats=True, enabled=True)]
    for exists in (True, False):
        alarms = [a.copy() for a in others] + ([alarm()] if exists else [])
        assert simulate(actions, alarms) == (["enable"] if exists else ["create"])
        assert alarms == others + [alarm(enabled=True)]
    print("QA Alarm checks passed: presets, 1,440 picker times, malformed input, cancellation, duplicates and recurring alarms.")


if __name__ == "__main__":
    generator = runpy.run_path(str(ROOT / "tools" / "make_clock_shortcuts.py"))
    check(plistlib.loads(plistlib.dumps(generator["alarm_workflow"](), fmt=plistlib.FMT_BINARY)))
    # The panel must also reach its final action when a matching alarm is already on.
    panel = generator["alarm_workflow"]()
    actions = panel["WFWorkflowActions"]
    clock = next(i for i, a in enumerate(actions) if a["WFWorkflowActionIdentifier"].endswith(".text.split"))
    selected = actions[clock]["WFWorkflowActionParameters"]["text"]
    actions[clock:] = generator["alarm_for_time"](selected, continue_after_alarm=True)
    assert all(not a["WFWorkflowActionIdentifier"].endswith(".exit") for a in actions[clock:])
    check(panel)
    for decoded in sys.argv[1:]:
        check(plistlib.loads(Path(decoded).read_bytes()))
