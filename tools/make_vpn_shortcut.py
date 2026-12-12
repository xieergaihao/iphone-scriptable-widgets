#!/usr/bin/env python3
"""Сборка кнопки QA VPN и отдельных автоматизаций Happ для Alipay."""
import argparse
from make_clock_shortcuts import U, act, ref, tokentext, condition, workflow, build


def find_vpn(uid, names=(), first=False, *, exact=False):
    params = {"UUID": uid, "WFContentItemInputParameter": "Library"}
    if names:
        params["WFContentItemFilter"] = {
            "WFSerializationType": "WFContentPredicateTableTemplate",
            "Value": {
                "WFActionParameterFilterPrefix": 0,  # Любое из имён
                "WFContentPredicateBoundedDate": False,
                "WFActionParameterFilterTemplates": [
                    {"Operator": 4 if exact else 99, "Property": "Name", "Removable": True, "Values": {"String": name}}
                    for name in names
                ],
            },
        }
    if first:
        params.update(WFContentItemLimitEnabled=True, WFContentItemLimitNumber=1)
    return act("is.workflow.actions.filter.vpns", params)


def select_one(uid, selected):
    return [
        act("is.workflow.actions.choosefromlist", {
            "UUID": selected, "WFInput": ref(uid, "Found VPNs"),
            "WFChooseFromListActionPrompt": "Какой VPN переключить?", "WFChooseFromListActionSelectMultiple": False}),
        toggle(selected, "Chosen Item")
    ]


def toggle(uid, name):
    return act("is.workflow.actions.vpn.set", {"WFVPNOperation": "Toggle", "WFVPN": ref(uid, name)})


def vpn_workflow():
    found, count, all_vpns, current = U(), U(), U(), U()
    single, many, connected = U(), U(), U()
    actions = [
        find_vpn(found, ["Happ", "Sota"]),
        act("is.workflow.actions.count", {"UUID": count, "Input": ref(found, "Found VPNs")}),
        condition(single, 0, ref(count, "Count"), WFCondition=4, WFNumberValue=1),
        toggle(found, "Found VPNs"),
        condition(single, 1),
        condition(many, 0, ref(count, "Count"), WFCondition=2, WFNumberValue=1),
        *select_one(found, U()),
        condition(many, 1),
        find_vpn(all_vpns),
        *select_one(all_vpns, U()),
        condition(many, 2),
        condition(single, 2),
        act("is.workflow.actions.delay", {"WFDelayTime": 1.5}),
        act("is.workflow.actions.vpn.get", {"UUID": current}),
        condition(connected, 0, ref(current, "Current VPN"), WFCondition=100),
        act("is.workflow.actions.notification", {
            "WFNotificationActionTitle": "VPN включён", "WFNotificationActionSound": False,
            "WFNotificationActionBody": tokentext(current, "Current VPN")}),
        condition(connected, 1),
        act("is.workflow.actions.notification", {
            "WFNotificationActionTitle": "VPN не подключён", "WFNotificationActionSound": False}),
        condition(connected, 2)
    ]
    return workflow(actions, 59511, 463140863)


# В автоматизациях Alipay не меняем выбор провайдера и не открываем меню.
def quiet(operation):
    found, count, fallback, group = U(), U(), U(), U()
    def apply(uid):
        return act("is.workflow.actions.vpn.set", {"WFVPNOperation": operation, "WFVPN": ref(uid, "Found VPNs")})
    return workflow([
        find_vpn(found, ["Happ"], first=True),
        act("is.workflow.actions.count", {"UUID": count, "Input": ref(found, "Found VPNs")}),
        condition(group, 0, ref(count, "Count"), WFCondition=2, WFNumberValue=0),
        apply(found),
        condition(group, 1),
        find_vpn(fallback, first=True),
        apply(fallback),
        condition(group, 2)
    ], 59511, 463140863)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=["button", "automation"])
    args = parser.parse_args()
    if args.only != "automation":
        build("QA VPN", vpn_workflow())
    if args.only != "button":
        build("VPN выкл", quiet("Disconnect"))
        build("VPN вкл", quiet("Connect"))
