"""Simulate the panel plist with fake Scriptable replies, Clock and VPN profiles."""
import json
import plistlib
import re
import sys
from datetime import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from make_clock_shortcuts import alarm_for_time, alarm_lookup
from make_qa_panel import P, SCRIPTABLE, panel_workflow


def normalized(actions):
    ids = {}
    return re.sub(r"[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}",
                  lambda m: ids.setdefault(m[0], str(len(ids))), json.dumps(actions, sort_keys=True))


def prepare(wf):
    assert wf["WFWorkflowHasShortcutInputVariables"]
    assert wf["WFWorkflowInputContentItemClasses"] == ["WFStringContentItem"]
    actions = wf["WFWorkflowActions"]
    steps = [(a["WFWorkflowActionIdentifier"].removeprefix(P), a["WFWorkflowActionParameters"]) for a in actions]
    assert [op for op, _ in steps[:4]] == ["gettext", SCRIPTABLE + "ParameterizedRunScriptIntent",
                                          "gettext", SCRIPTABLE + "RefreshAllWidgetsIntent"]
    assert all(op != "returntohomescreen" for op, _ in steps)
    assert steps[-1][0] == "conditional" and steps[-1][1]["WFControlFlowMode"] == 2
    # A generic attachment resolves in a Python mock but is not a native date field.
    date_steps = [i for i, (op, _) in enumerate(steps) if op == "format.date"]
    for i in date_steps:
        op, picker = steps[i-1]
        assert op == "ask" and picker["WFInputType"] == "Time"
        date = steps[i][1]["WFDate"]
        assert date["WFSerializationType"] == "WFTextTokenString", date
        assert date["Value"] == {"string": "\ufffc", "attachmentsByRange": {"{0, 1}": {
            "Type": "ActionOutput", "OutputUUID": picker["UUID"], "OutputName": "Provided Input"}}}
    assert len(date_steps) == 2  # demo and live
    # Check the signed descriptor independently of the generator. A legacy
    # workflow ID in AppIntentDescriptor imported as "Unknown Action".
    finds = [p for op, p in steps if op.endswith(".MTGetAlarmsIntent")]
    for p in finds:
        desc = p["AppIntentDescriptor"]
        assert (desc["BundleIdentifier"], desc["AppIntentIdentifier"]) == ("com.apple.clock", "AlarmEntity"), desc
    assert len(finds) == 3
    # verify-alarm.py exercises the write policy. Verify each complete block
    # before simulating reads and writes as distinct events.
    splits = [i for i, (op, _) in enumerate(steps) if op == "text.split"]
    assert len(splits) == 3
    for i in reversed(splits):
        token = steps[i][1]["text"]
        if i == splits[-1]:
            clock = alarm_for_time(token, continue_after_alarm=True)
            replacement = ("clock", {"time": token})
        else:
            clock, _ = alarm_lookup(token)
            replacement = ("lookup", {"time": token, "UUID": steps[i+len(clock)-1][1]["UUID"]})
        assert normalized(actions[i:i+len(clock)]) == normalized(clock)
        steps[i:i+len(clock)] = [replacement]
    return steps


def simulate(steps, choice, answer=None, profiles=(), matches=0, bad_format=None):
    out, trace, active, result = {}, [], [], None
    incoming = "" if choice == "ready" else "opaque"

    def resolve(token):
        if not isinstance(token, dict):
            return token
        v = token["Value"]
        if token["WFSerializationType"] == "WFTextTokenAttachment":
            return out[v["OutputUUID"]]
        assert token["WFSerializationType"] == "WFTextTokenString"
        s = v["string"]
        slots = v["attachmentsByRange"]
        assert len(slots) == s.count("\ufffc")
        for pos in reversed([i for i, ch in enumerate(s) if ch == "\ufffc"]):
            offset = len(s[:pos].encode("utf-16-le")) // 2
            ref = slots["{%d, 1}" % offset]
            value = incoming if ref["Type"] == "ExtensionInput" else out[ref["OutputUUID"]]
            s = s[:pos] + str(value) + s[pos+1:]
        return s

    for op, p in steps:
        if op == "conditional":
            mode, group = p["WFControlFlowMode"], p["GroupingIdentifier"]
            if mode == 0:
                take = False
                if all(flag for _, flag in active):
                    v, code = resolve(p["WFInput"]["Variable"]), p["WFCondition"]
                    assert code in (100, 101, 2, 4)
                    want = p.get("WFNumberValue", p.get("WFConditionalActionString"))
                    if code in (100, 101):
                        take = bool(v) == (code == 100)
                    else:
                        take = v > want if code == 2 else v == want
                active.append((group, take))
            else:
                prior, taken = active.pop()
                assert prior == group and mode in (1, 2)
                if mode == 1:
                    # Otherwise must never reactivate a branch skipped by a parent.
                    active.append((group, not taken and all(flag for _, flag in active)))
        if not all(flag for _, flag in active):
            continue
        if op == "gettext":
            result = resolve(p["WFTextActionText"])
        elif op == SCRIPTABLE + "ParameterizedRunScriptIntent":
            assert p["fileName"] == "QuickActions" and not p["runInApp"] and not p["ShowWhenRun"]
            assert resolve(p["parameter"]) == "qa-panel:" + incoming
            result = choice
        elif op == SCRIPTABLE + "RefreshAllWidgetsIntent":
            assert not p["ShowWhenRun"]
        elif op == "text.match":
            assert p["WFMatchTextCaseSensitive"]
            result = re.search(p["WFMatchTextPattern"].replace(r"\z", r"\Z"), resolve(p["text"]))
        elif op == "text.replace":
            result = resolve(p["WFInput"]).replace(p["WFReplaceTextFind"], p["WFReplaceTextReplace"])
        elif op in ("ask", "choosefromlist"):
            if op == "ask":
                trace.append(p["WFInputType"])
                result = answer
            else:
                assert not p["WFChooseFromListActionSelectMultiple"] and resolve(p["WFInput"]) == profiles
                trace.append("list")
                if answer is not None:
                    result = [profiles[answer]]
            if answer is None:
                return trace
        elif op == "format.date":
            assert p["WFDateFormatStyle"] == "Custom" and p["WFDateFormat"] == "HH:mm"
            assert p["WFLocale"] == "en_US_POSIX"
            result = time.fromisoformat(resolve(p["WFDate"])).strftime("%H:%M") if bad_format is None else bad_format
        elif op == "lookup":
            trace.append("lookup/" + resolve(p["time"]))
            result = [object() for _ in range(matches)]
        elif op == "clock":
            trace.append("alarm/" + resolve(p["time"]))
        elif op == "timer.start":
            qty = p["WFDuration"]["Value"]
            assert qty["Unit"] == "min"
            trace.append("timer/" + str(resolve(qty["Magnitude"])))
        elif op == "filter.vpns":
            assert not p.get("WFContentItemLimitEnabled") and p["WFContentItemInputParameter"] == "Library"
            result = profiles
            if "WFContentItemFilter" in p:
                row, = p["WFContentItemFilter"]["Value"]["WFActionParameterFilterTemplates"]
                assert row["Property"] == "Name" and row["Operator"] == 4
                result = [name for name in profiles if name == row["Values"]["String"]]
        elif op == "count":
            assert p["WFCountType"] == "Items"
            result = len(resolve(p["Input"]))
        elif op == "vpn.set":
            assert p["WFVPNOperation"] == "Toggle"
            name, = resolve(p["WFVPN"])
            trace.append("vpn/" + name)
        elif op == "showresult":
            trace.append(resolve(p["Text"]))
        elif op == "exit":
            return trace
        else:
            assert op in ("conditional", "nothing"), op
        if "UUID" in p:
            out[p["UUID"]] = result
    assert not active, "Unclosed conditional branch"
    return trace


def check(wf):
    steps = prepare(wf)
    def run(*args, **kwargs):
        return simulate(steps, *args, **kwargs)
    for count in (0, 1, 3):
        read, message = run("ready", matches=count)
        assert read == "lookup/08:40"
        assert "QuickActions" in message and "08:40" in message and f"— {count}." in message
    profiles = ["Office", "Happ Plus", "Sota Connect"]
    groups = {"alarm": "08:00 08:40 09:30 18:00 19:00 20:00 21:00 22:00 23:00".split(),
              "timer": "5 10 15 20 25 30 45 60 90".split(), "vpn": profiles[1:]}
    for group, presets in groups.items():
        for value in presets + ["other"]:
            route = group + "/" + value
            if route == "alarm/other":
                assert run("demo/" + route) == ["Time"]  # cancel
                continue
            if group == "alarm":
                read, message = run("demo/" + route, matches=2)
                assert read == "lookup/" + value and "— 2." in message
            else:
                message, = run("demo/" + route)
            assert "Ничего не изменено" in message and (value if value != "other" else "ручной выбор") in message
            if value != "other":
                assert run(route, profiles=profiles) == [route]
    for when in ("00:00", "00:07", "07:23", "08:40", "12:00", "13:06", "23:59"):
        assert run("alarm/other", when) == ["Time", "alarm/" + when]
        prompt, read, message = run("demo/alarm/other", when, matches=1)
        assert prompt == "Time" and read == "lookup/" + when
        assert when in message and "— 1." in message and "Ничего не изменено" in message
    for route in ("alarm/other", "demo/alarm/other"):
        for invalid in ("", "7:23", "24:00", "12:60", "12:04 AM", "08:40\n"):
            assert run(route, "07:23", bad_format=invalid) == ["Time", "Время не распознано. Будильник не изменён."]
    assert run("timer/other", 17) == ["Number", "timer/17"]
    assert run("alarm/other") == ["Time"] and run("timer/other") == ["Number"]
    for minutes in (0, -1):
        assert run("timer/other", minutes) == ["Number", "Укажи число минут больше нуля."]
    for name in profiles[1:]:
        for saved in ([], [name + " HK"], [name, name], ["Office"]):
            message, = run("vpn/" + name, profiles=saved)
            assert "однозначно" in message
    assert run("vpn/other", 0, profiles) == ["list", "vpn/Office"]
    assert run("vpn/other", profiles=["Office"]) == ["list"]
    assert "нет доступных" in run("vpn/other")[0]
    for invalid in ("", "expired", "timer/0", "timer/100", "alarm/08:41", "alarm/08:40\n", "vpn/Office"):
        message, = run(invalid, profiles=profiles)
        assert "устарел" in message
    print("QA Panel passed: 23 live/demo routes, read-only Clock queries, custom inputs, VPN matching, cancellation and no forced Home.")


check(panel_workflow())
for filename in sys.argv[1:]:
    check(plistlib.loads(Path(filename).read_bytes()))
