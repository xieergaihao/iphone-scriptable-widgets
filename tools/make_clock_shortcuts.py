#!/usr/bin/env python3
"""Собирает и подписывает QA Timer.shortcut и QA Alarm.shortcut (меню с пресетами + «Другое…»)."""
import argparse, plistlib, subprocess, tempfile, uuid
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "Shortcuts"
U = lambda: str(uuid.uuid4()).upper()


def act(ident, params):
    return {"WFWorkflowActionIdentifier": ident, "WFWorkflowActionParameters": params}


def ref(u, name):
    return {"Value": {"OutputUUID": u, "Type": "ActionOutput", "OutputName": name},
            "WFSerializationType": "WFTextTokenAttachment"}


def text(s):
    return {"Value": {"string": s, "attachmentsByRange": {}}, "WFSerializationType": "WFTextTokenString"}


def tokentext(u, name):
    return {"Value": {"string": "￼", "attachmentsByRange": {"{0, 1}": {
        "OutputUUID": u, "Type": "ActionOutput", "OutputName": name}}},
        "WFSerializationType": "WFTextTokenString"}


def menu(prompt, items, body):
    g = U()
    acts = [act("is.workflow.actions.choosefrommenu", {
        "GroupingIdentifier": g, "WFControlFlowMode": 0,
        "WFMenuPrompt": prompt, "WFMenuItems": items})]
    for t in items:
        acts.append(act("is.workflow.actions.choosefrommenu", {
            "GroupingIdentifier": g, "WFControlFlowMode": 1, "WFMenuItemTitle": t}))
        acts += body(t)
    acts.append(act("is.workflow.actions.choosefrommenu", {"GroupingIdentifier": g, "WFControlFlowMode": 2}))
    return acts


def timer(mag):
    return act("is.workflow.actions.timer.start", {
        "WFDuration": {"Value": {"Magnitude": mag, "Unit": "min"},
                       "WFSerializationType": "WFQuantityFieldValue"}})


CLOCK = {"BundleIdentifier": "com.apple.clock", "Name": "Clock", "TeamIdentifier": "0000000000"}
LABEL = "Будильник"


def clock_action(intent, **params):
    # Find Alarms is an entity query. MTGetAlarmsIntent is only its legacy
    # workflow identifier. Using it in the descriptor makes the action unknown.
    descriptor = {"GetAlarms": "AlarmEntity", "ToggleAlarm": "ToggleAlarmIntent",
                  "CreateAlarm": "CreateAlarmIntent"}[intent]
    return act("com.apple.mobiletimer-framework.MobileTimerIntents.MT" + intent + "Intent", {
        **params, "AppIntentDescriptor": {**CLOCK, "AppIntentIdentifier": descriptor}})


def timer_body(t):
    if t != "Другое…":
        return [timer(t.split()[0])]
    a = U()
    return [act("is.workflow.actions.ask", {"UUID": a, "WFAskActionPrompt": "Сколько минут?", "WFInputType": "Number"}),
            timer(ref(a, "Provided Input"))]


def alarm_body(t):
    if t != "Другое…":
        return [act("is.workflow.actions.gettext", {"WFTextActionText": text(t)})]
    picked, formatted, valid, missing = U(), U(), U(), U()
    # WFDate is a date text field. A bare attachment can lose the chosen
    # time. Keep the native picker and return plain HH:mm, like a preset.
    return [
        act("is.workflow.actions.ask", {
            "UUID": picked, "WFAskActionPrompt": "На какое время поставить будильник?", "WFInputType": "Time"}),
        act("is.workflow.actions.format.date", {
            "UUID": formatted, "WFDate": tokentext(picked, "Provided Input"),
            "WFDateFormatStyle": "Custom", "WFDateFormat": "HH:mm", "WFLocale": "en_US_POSIX"}),
        act("is.workflow.actions.text.match", {
            "UUID": valid, "text": tokentext(formatted, "Formatted Date"),
            "WFMatchTextPattern": r"\A(?:[01][0-9]|2[0-3]):[0-5][0-9]\z", "WFMatchTextCaseSensitive": True}),
        condition(missing, 0, ref(valid, "Matches"), WFCondition=101),
        act("is.workflow.actions.showresult", {"Text": text("Время не распознано. Будильник не изменён.")}),
        act("is.workflow.actions.exit", {}),
        condition(missing, 2),
        act("is.workflow.actions.gettext", {
            "UUID": U(), "WFTextActionText": tokentext(formatted, "Formatted Date")}),
    ]


def variable(name):
    return {"WFSerializationType": "WFTextTokenAttachment",
            "Value": {"Type": "Variable", "VariableName": name}}


def alarm_item(loop_output, number_property=None):
    # Link the actual repeat output, independently of the device language.
    item = ref(loop_output, "Repeat Item")
    if number_property:
        item["Value"]["Aggrandizements"] = [
            {"Type": "WFPropertyVariableAggrandizement", "PropertyName": number_property,
             "PropertyUserInfo": {"WFLinkEntityContentPropertyUserInfoPropertyIdentifier": number_property}},
            {"Type": "WFCoercionVariableAggrandizement", "CoercionItemClass": "WFNumberContentItem"}]
    return item


def condition(group, mode, subject=None, **comparison):
    params = {"GroupingIdentifier": group, "WFControlFlowMode": mode}
    if subject:
        params.update(WFInput={"Type": "Variable", "Variable": subject}, **comparison)
    return act("is.workflow.actions.conditional", params)


def alarm_actions():
    # И пресеты, и ручной ввод дают время HH:mm. Ищем только свои одноразовые
    # будильники, не меняя расписания, названия и звуки других будильников.
    actions = menu(LABEL, ALARMS, alarm_body)
    selected = U()
    actions[-1]["WFWorkflowActionParameters"]["UUID"] = selected
    return actions + alarm_for_time(tokentext(selected, "Menu Result"))


def alarm_lookup(selected_time):
    """Read-only Clock query shared by setup checks, demo and live choices."""
    split, hour, minute, found = U(), U(), U(), U()
    actions = [act("is.workflow.actions.text.split", {
        "UUID": split, "text": selected_time,
        "WFTextSeparator": "Custom", "WFTextCustomSeparator": ":"})]
    for uid, which in [(hour, "First Item"), (minute, "Last Item")]:
        actions.append(act("is.workflow.actions.getitemfromlist", {
            "UUID": uid, "WFInput": ref(split, "Split Text"), "WFItemSpecifier": which}))

    filters = [{"Property": key, "Operator": 4, "Removable": True, "Values": values}
               for key, values in [
                   ("label", {"String": LABEL}),
                   ("hours", {"Number": ref(hour, "Item from List")}),
                   ("minutes", {"Number": ref(minute, "Item from List")})]]
    actions.append(clock_action("GetAlarms", UUID=found, WFContentItemInputParameter="Library",
        WFContentItemFilter={"WFSerializationType": "WFContentPredicateTableTemplate", "Value": {
            "WFContentPredicateBoundedDate": False, "WFActionParameterFilterPrefix": 1,
            "WFActionParameterFilterTemplates": filters}}))

    return actions, ref(found, "Alarms")


def alarm_for_time(selected_time, *, continue_after_alarm=False):
    """Общий поиск для меню Часов и для уже выбранного в виджете HH:mm."""
    actions, found = alarm_lookup(selected_time)
    # Если среди старых дублей уже есть включённый, выходим без изменений.
    # Иначе включаем только один. Переключение on/off и удаление не используем.
    loop, item, once, enabled, reuse = U(), U(), U(), U(), U()
    candidate = "Найденный будильник"
    active = "Уже включён"
    skip = U()
    # В панели после обработки будильника есть общий завершающий шаг.
    # Запоминаем любой активный экземпляр, даже если за ним идут отключённые.
    on_enabled = (act("is.workflow.actions.setvariable", {
        "WFVariableName": active, "WFInput": alarm_item(item)})
        if continue_after_alarm else act("is.workflow.actions.exit", {}))
    actions += [
        act("is.workflow.actions.repeat.each", {"GroupingIdentifier": loop, "WFControlFlowMode": 0,
                                               "UUID": item, "WFInput": found}),
        condition(once, 0, alarm_item(item, "repeats"), WFCondition=4, WFNumberValue=0),
        condition(enabled, 0, alarm_item(item, "enabled"), WFCondition=4, WFNumberValue=1),
        on_enabled,
        condition(enabled, 2),
        act("is.workflow.actions.setvariable", {"WFVariableName": candidate, "WFInput": alarm_item(item)}),
        condition(once, 2),
        act("is.workflow.actions.repeat.each", {"GroupingIdentifier": loop, "WFControlFlowMode": 2}),
    ]
    if continue_after_alarm:
        actions += [condition(skip, 0, variable(active), WFCondition=100),
                    act("is.workflow.actions.nothing", {}), condition(skip, 1)]
    actions += [
        condition(reuse, 0, variable(candidate), WFCondition=100),
        clock_action("ToggleAlarm", alarm=variable(candidate), operation="turn", state=True, ShowWhenRun=False),
        condition(reuse, 1),
        clock_action("CreateAlarm", dateComponents=selected_time,
                     name=text(LABEL), allowsSnooze=True, ShowWhenRun=False),
        condition(reuse, 2),
    ]
    if continue_after_alarm:
        actions.append(condition(skip, 2))
    return actions


def workflow(actions, glyph, color):
    return {"WFWorkflowClientVersion": "2607.0.2", "WFWorkflowMinimumClientVersion": 900,
            "WFWorkflowMinimumClientVersionString": "900",
            "WFWorkflowIcon": {"WFWorkflowIconStartColor": color, "WFWorkflowIconGlyphNumber": glyph},
            "WFWorkflowInputContentItemClasses": [], "WFWorkflowTypes": [],
            "WFWorkflowImportQuestions": [], "WFWorkflowActions": actions}


def build(name, wf):
    OUT.mkdir(exist_ok=True)
    # При неудачной подписи оставляем предыдущий рабочий файл на месте.
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        raw = Path(tmp) / (name + ".unsigned.shortcut")
        signed = Path(tmp) / (name + ".shortcut")
        raw.write_bytes(plistlib.dumps(wf, fmt=plistlib.FMT_BINARY))
        subprocess.run(["shortcuts", "sign", "--mode", "anyone",
                        "--input", str(raw), "--output", str(signed)], check=True)
        if not signed.read_bytes().startswith(b"AEA1"):
            raise ValueError("Ожидался подписанный файл " + name)
        signed.replace(OUT / signed.name)
        print("OK", OUT / signed.name)


TIMERS = ["10 мин", "15 мин", "20 мин", "25 мин", "30 мин", "45 мин", "60 мин", "90 мин", "Другое…"]
ALARMS = ["08:00", "08:40", "09:30", "18:00", "19:00", "20:00", "21:00", "22:00", "23:00", "Другое…"]

def alarm_workflow():
    return workflow(alarm_actions(), 59511, 4274264319)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", choices=["timer", "alarm"])
    args = parser.parse_args()
    if args.only != "alarm":
        build("QA Timer", workflow(menu("Таймер", TIMERS, timer_body), 59446, 4282601983))
    if args.only != "timer":
        build("QA Alarm", alarm_workflow())
