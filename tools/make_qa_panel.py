#!/usr/bin/env python3
"""QA Panel executes one choice already made in the Scriptable widget."""
import re
from contextlib import contextmanager

from assistant_text import tokens
from make_clock_shortcuts import (
    ALARMS, TIMERS, U, act, alarm_body, alarm_for_time, alarm_lookup, build, condition, ref, text, timer, workflow
)
from make_vpn_shortcut import find_vpn, select_one, toggle

NAME = "QA Panel"
P = "is.workflow.actions."
SCRIPTABLE = "dk.simonbs.Scriptable."
PROFILES = ("Sota Connect", "Happ Plus")


def panel_workflow():
    rows = []
    source = {"Value": {"Type": "ExtensionInput"}, "WFSerializationType": "WFTextTokenAttachment"}

    def add(op, label, **params):
        uid = U()
        rows.append(act(P + op, {"UUID": uid, **params}))
        return ref(uid, label)

    @contextmanager
    def when(subject, code=100, **comparison):
        group = U()
        rows.append(condition(group, 0, subject, WFCondition=code, **comparison))
        yield
        rows.append(condition(group, 2))

    def stop(message=None):
        if message:
            rows.append(act(P + "showresult", {"Text": text(message) if isinstance(message, str) else message}))
        rows.append(act(P + "exit", {}))

    # Finish at the last End If. Even a final Go Home left the shortcut
    # running on the iPhone during testing.
    branches = []

    @contextmanager
    def route(subject, code=100, **comparison):
        group = U()
        branches.append(group)
        rows.append(condition(group, 0, subject, WFCondition=code, **comparison))
        yield
        rows.append(condition(group, 1))

    def matches(pattern):
        return add("text.match", "Matches", text=tokens(choice), WFMatchTextPattern=pattern,
                   WFMatchTextCaseSensitive=True)

    def need_one(found, message):
        count = add("count", "Count", Input=ref(found, "Found VPNs"), WFCountType="Items")
        group = U()
        rows.extend([condition(group, 0, count, WFCondition=4, WFNumberValue=1),
                     act(P + "nothing", {}), condition(group, 1)])
        stop(message)
        rows.append(condition(group, 2))

    # URLs contain a single opaque ID. Only Scriptable can resolve it against
    # the current local panel. No pasted shortcut name, profile or time is run.
    request = add("gettext", "Text", WFTextActionText=tokens("qa-panel:", source))
    result = U()
    rows.append(act(SCRIPTABLE + "ParameterizedRunScriptIntent", {
        "UUID": result, "fileName": "QuickActions", "parameter": request,
        "runInApp": False, "ShowWhenRun": False}))
    choice = add("gettext", "Text", WFTextActionText=tokens(ref(result, "Result")))
    rows.append(act(SCRIPTABLE + "RefreshAllWidgetsIntent", {"ShowWhenRun": False}))

    # Use the actual Clock lookup before reporting success. No create/enable
    # actions exist in these checks, even when there are zero matches.
    def check_clock(selected_time, message):
        lookup, found = alarm_lookup(selected_time)
        rows.extend(lookup)
        count = add("count", "Count", Input=found, WFCountType="Items")
        stop(tokens(message, "\nСовпадений в «Часах» по времени и метке «Будильник» — ", count,
                    ". Ничего не изменено."))

    def alarm_time(prefix):
        # Both demo and live use the same picker, formatter and validation.
        group, selected = U(), U()
        rows.append(condition(group, 0, choice, WFCondition=4, WFConditionalActionString=prefix + "other"))
        rows.extend(alarm_body("Другое…"))
        rows.append(condition(group, 1))
        add("text.replace", "Updated Text", WFInput=tokens(choice),
            WFReplaceTextFind=prefix, WFReplaceTextReplace="")
        end = condition(group, 2)
        end["WFWorkflowActionParameters"]["UUID"] = selected
        rows.append(end)
        return ref(selected, "If Result")

    allowed = "|".join(re.escape(t) for t in ALARMS if t != "Другое…")
    with when(choice, 4, WFConditionalActionString="ready"):
        check_clock(text("08:40"), "QuickActions · Проверка 08:40")

    with when(matches(r"\Ademo/alarm/(?:" + allowed + r"|other)\z")):
        at = alarm_time("demo/alarm/")
        check_clock(tokens(at), at)

    with route(matches(r"\Ademo/")):
        label = choice
        for prefix, replacement in (("alarm", "Будильник · "), ("timer", "Таймер, мин · "), ("vpn", "VPN · ")):
            label = add("text.replace", "Updated Text", WFInput=tokens(label),
                        WFReplaceTextFind="demo/" + prefix + "/", WFReplaceTextReplace=replacement)
        label = add("text.replace", "Updated Text", WFInput=tokens(label),
                    WFReplaceTextFind="other", WFReplaceTextReplace="ручной выбор")
        rows.append(act(P + "showresult", {"Text": tokens(label, "\nВыбор получен. Ничего не изменено.")}))

    # Share the exact one-off alarm lookup, including the enabled/duplicate path.
    with route(matches(r"\Aalarm/(?:" + allowed + r"|other)\z")):
        at = alarm_time("alarm/")
        rows.extend(alarm_for_time(tokens(at), continue_after_alarm=True))

    presets = ["5"] + [t.split()[0] for t in TIMERS if t != "Другое…"]
    with route(matches(r"\Atimer/(?:" + "|".join(presets) + r")\z")):
        for minutes in presets:
            with when(choice, 4, WFConditionalActionString="timer/" + minutes):
                rows.append(timer(minutes))
    with route(choice, 4, WFConditionalActionString="timer/other"):
        minutes = add("ask", "Provided Input", WFAskActionPrompt="Сколько минут?", WFInputType="Number")
        positive = U()
        rows.extend([condition(positive, 0, minutes, WFCondition=2, WFNumberValue=0),
                     timer(minutes), condition(positive, 1)])
        stop("Укажи число минут больше нуля.")
        rows.append(condition(positive, 2))

    for profile in PROFILES:
        with route(choice, 4, WFConditionalActionString="vpn/" + profile):
            found = U()
            # A provider substring could also select a different saved profile.
            rows.append(find_vpn(found, [profile], exact=True))
            need_one(found, f"Не удалось однозначно найти «{profile}». Открой VPN → Все.")
            rows.append(toggle(found, "Found VPNs"))
    with route(choice, 4, WFConditionalActionString="vpn/other"):
        found = U()
        rows.append(find_vpn(found))
        count = add("count", "Count", Input=ref(found, "Found VPNs"), WFCountType="Items")
        available = U()
        rows.append(condition(available, 0, count, WFCondition=2, WFNumberValue=0))
        rows.extend(select_one(found, U()))
        rows.append(condition(available, 1))
        stop("На устройстве нет доступных профилей VPN.")
        rows.append(condition(available, 2))

    stop("Выбор устарел или уже выполнен. Открой меню заново в виджете QuickActions.")
    rows.extend(condition(group, 2) for group in reversed(branches))
    wf = workflow(rows, 59511, 463140863)
    wf.update(WFWorkflowInputContentItemClasses=["WFStringContentItem"],
              WFWorkflowHasShortcutInputVariables=True)
    return wf


if __name__ == "__main__":
    build(NAME, panel_workflow())
