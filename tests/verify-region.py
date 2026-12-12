#!/usr/bin/env python3
"""Offline execution of generated actions against synthetic SIM, GPS and VPN data."""
import plistlib
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
from make_region_shortcut import APPLE, WF, region_workflow

HOME, AWAY, VPN = "Island", "Rail", "Example VPN"
CN = ("China", "Guangdong", "Shenzhen")
HK = ("Hong Kong SAR, China", "", "Kowloon")


def make(*, disconnect=True, apply=True, vpn=VPN):
    wf = region_workflow(HOME, AWAY, vpn, disconnect, apply)
    rows = plistlib.loads(plistlib.dumps(wf, fmt=plistlib.FMT_BINARY))["WFWorkflowActions"]
    result, stack = [], []
    for row in rows:
        name, p = row["WFWorkflowActionIdentifier"], row["WFWorkflowActionParameters"]
        if name.startswith(APPLE + "."):
            op = name.split(".")[-1]
            assert p["AppIntentDescriptor"]["AppIntentIdentifier"] == op
            assert p["AppIntentDescriptor"]["BundleIdentifier"] == APPLE
            assert op in {"CellularPlanEntity", "ToggleCellularPlanAction", "SetDefaultCellularPlanAction"}
        else:
            assert name.startswith(WF)
            op = name[len(WF):]
            assert op in {"getcurrentlocation", "properties.locations", "text.match", "conditional", "exit",
                          "count", "nothing", "filter.vpns", "vpn.get", "vpn.set", "getitemname",
                          "delay", "showresult", "notification"}
        if not apply:
            assert op not in {"ToggleCellularPlanAction", "SetDefaultCellularPlanAction", "vpn.set"}
        if op == "conditional":
            mode, k = p["WFControlFlowMode"], p["GroupingIdentifier"]
            if mode == 0:
                stack.append(k)
            else:
                assert k == stack[-1]
                if mode == 2:
                    stack.pop()
        result.append((op, p))
    assert not stack
    return result


def simulate(steps, where, data=HOME, enabled=False, voice=HOME, connected=None,
             profiles=(VPN,), labels=(HOME, AWAY), offline=False, failure=None):
    outputs, active, changes = {}, [True], []

    def resolve(token):
        v = token["Value"]
        value = outputs[v["OutputUUID"]]
        if "Aggrandizements" in v:
            prop, number = v["Aggrandizements"]
            assert len(value) == 1 and number["CoercionItemClass"] == "WFNumberContentItem"
            return int(value[0][prop["PropertyName"]])
        return value

    def literal(token):
        s = token["Value"]["string"]
        for key in token["Value"]["attachmentsByRange"]:
            index = int(key[1:key.index(",")])
            assert s[index] == "\ufffc"
        return re.sub("\ufffc", lambda m: resolve({"Value": token["Value"]["attachmentsByRange"][
            "{%d, 1}" % m.start()]}), s)

    for op, p in steps:
        value = None
        if op == "conditional":
            mode = p["WFControlFlowMode"]
            if mode == 2:
                active.pop()
            elif mode == 1:
                active[-1] = active[-2] and not active[-1]
            elif not active[-1]:
                active.append(False)
            else:
                actual = resolve(p["WFInput"]["Variable"])
                expected = p.get("WFNumberValue", p.get("WFConditionalActionString"))
                active.append({4: actual == expected, 5: actual != expected,
                               100: bool(actual), 101: not actual}[p["WFCondition"]])
        elif not active[-1]:
            continue
        elif op == "exit":
            break
        elif op == "getcurrentlocation":
            value = dict(zip(("Country", "State", "City"), where))
        elif op == "properties.locations":
            value = resolve(p["WFInput"])[p["WFContentItemPropertyName"]]
        elif op == "text.match":
            value = re.search(p["WFMatchTextPattern"].replace(r"\z", r"\Z"), literal(p["text"]))
        elif op in {"CellularPlanEntity", "filter.vpns"}:
            assert p["WFContentItemInputParameter"] == "Library" and not p.get("WFContentItemLimitEnabled")
            filt, = p["WFContentItemFilter"]["Value"]["WFActionParameterFilterTemplates"]
            assert filt["Operator"] == 4
            label = filt["Values"]["String"]
            if op == "CellularPlanEntity":
                assert filt["Property"] == "label"
                value = [dict(label=x, isActive=enabled if x == AWAY else not offline,
                              isDefaultDataLine=x == data, isDefaultVoiceLine=x == voice)
                         for x in labels if x == label]
            else:
                assert filt["Property"] == "Name"
                value = [x for x in profiles if x == label]
        elif op == "count":
            value = len(resolve(p["Input"]))
        elif op == "ToggleCellularPlanAction":
            plan, = resolve(p["plan"])
            assert plan["label"] == AWAY and p["operation"] == "turn"
            if not p["state"]:
                assert data == HOME and voice == HOME
            changes.append("on" if p["state"] else "off")
            if failure != "line":
                enabled = p["state"]
        elif op == "SetDefaultCellularPlanAction":
            plan, = resolve(p["plan"])
            assert plan["isActive"] and p["type"] == "data" and not p["allowCellularDataSwitching"]
            changes.append(plan["label"])
            if failure != "data":
                data = plan["label"]
        elif op == "vpn.get":
            value = connected
        elif op == "getitemname":
            value = resolve(p["WFInput"])
        elif op == "vpn.set":
            profile, = resolve(p["WFVPN"])
            verb = p["WFVPNOperation"]
            assert profile == VPN and verb in {"Connect", "Disconnect"}
            assert connected == (VPN if verb == "Disconnect" else None)
            changes.append(verb)
            connected = VPN if verb == "Connect" else None
        elif op == "showresult":
            changes.append("preview")
        else:
            assert op in {"nothing", "delay", "notification"}
        if "UUID" in p:
            assert p["UUID"] not in outputs
            outputs[p["UUID"]] = value
    return changes


def check():
    wf = make()
    outbound = ["on", AWAY, "Connect"]
    inbound = [HOME, "off", "Disconnect"]
    back = dict(data=AWAY, enabled=True, connected=VPN)
    assert simulate(wf, CN) == outbound
    assert simulate(wf, HK, **back) == inbound
    assert simulate(wf, ("中国", "广东省", "深圳市")) == outbound
    assert simulate(wf, ("China", "", "Shenzhen")) == outbound
    assert simulate(wf, ("Китай", "Гуандун", "Шэньчжэнь")) == outbound
    assert simulate(wf, ("中國香港特別行政區", "", ""), **back) == inbound
    assert simulate(wf, ("Гонконг", "", ""), **back) == inbound
    for loc in [("", "", ""), ("China", "", ""), ("Macao", "", ""), ("Hong Kong", "", "Shenzhen"),
                ("United States", "Guangdong", ""), ("China", "Hong Kong", "Shenzhen"),
                ("China", "广东省", "澳門"), ("Hong Kong", "Guangdong", "Kowloon"),
                ("China", "Taiwan", "Taipei"), ("China", "", "Guangzhou East")]:
        assert not simulate(wf, loc), loc
        assert not simulate(wf, loc, **back), loc
    assert not simulate(wf, CN, data=AWAY, enabled=True)
    assert not simulate(wf, HK, connected=VPN)
    assert not simulate(wf, HK, data=AWAY, enabled=True, voice=AWAY)
    assert not simulate(wf, CN, offline=True)
    assert not simulate(wf, CN, data="Other")
    assert not simulate(wf, CN, labels=(HOME,))
    assert not simulate(wf, CN, labels=(HOME, AWAY, AWAY))
    assert not simulate(wf, HK, labels=(HOME, HOME, AWAY), **back)
    assert simulate(wf, CN, enabled=True) == [AWAY, "Connect"]
    assert simulate(wf, HK, enabled=True, connected=VPN) == ["off", "Disconnect"]
    assert simulate(wf, CN, failure="line") == ["on"]
    assert simulate(wf, HK, failure="data", **back) == [HOME]
    assert simulate(wf, CN, connected="Different") == ["on", AWAY]
    assert simulate(wf, HK, data=AWAY, enabled=True, connected="Different") == [HOME, "off"]
    assert simulate(wf, CN, profiles=(VPN, VPN)) == ["on", AWAY]
    assert simulate(wf, HK, profiles=(), **back) == [HOME, "off"]
    assert simulate(make(disconnect=False), HK, **back) == [HOME, "Disconnect"]
    assert not simulate(make(disconnect=False), HK, enabled=True, connected=VPN)
    assert simulate(make(vpn=None), CN) == ["on", AWAY]
    assert simulate(make(apply=False), HK, **back) == ["preview"]
    assert simulate(make(apply=False), CN) == ["preview"]
    for a, b in [("a", "A"), ("", "b"), ("a", "b "), ("a", "a\n")]:
        try:
            region_workflow(a, b)
        except ValueError:
            continue
        raise AssertionError("invalid label accepted")
    print(f"OK · {len(wf)} actions · offline SIM, VPN and location checks")


if __name__ == "__main__":
    check()
