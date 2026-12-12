#!/usr/bin/env python3
"""Legacy QA Menu links. Keep Shortcuts in the foreground until the child finishes."""
from make_clock_shortcuts import U, act, build, condition, menu, ref, text, workflow
from assistant_text import tokens

NAME = "QA Menu"
P = "is.workflow.actions."
ROUTES = {
    "alarm": ("Будильник", "QA Alarm"),
    "timer": ("Таймер", "QA Timer"),
    "vpn": ("VPN", "QA VPN"),
    "home": ("Домой", "QA Home"),
}


def home_workflow():
    source = {"Value": {"Type": "ExtensionInput"}, "WFSerializationType": "WFTextTokenAttachment"}
    incoming, empty, chosen = U(), U(), U()
    labels = {label: key for key, (label, _) in ROUTES.items()}
    # A manual launch shows a chooser. A widget supplies a single exact key.
    rows = [
        act(P + "gettext", {"UUID": incoming, "WFTextActionText": tokens(source)}),
        condition(empty, 0, ref(incoming, "Text"), WFCondition=101),
        *menu("Что открыть?", list(labels), lambda label: [
            act(P + "gettext", {"WFTextActionText": text(labels[label])})]),
        condition(empty, 1),
        act(P + "gettext", {"WFTextActionText": tokens(ref(incoming, "Text"))}),
        condition(empty, 2),
    ]
    rows[-1]["WFWorkflowActionParameters"]["UUID"] = chosen
    # Do not accept a shortcut name or arbitrary arguments from a URL.
    for key, (_, target) in ROUTES.items():
        group = U()
        rows.extend([
            condition(group, 0, ref(chosen, "If Result"), WFCondition=4, WFConditionalActionString=key),
            act(P + "nothing", {}),
            act(P + "runworkflow", {"WFWorkflow": {"workflowName": target}, "UUID": U()}),
        ])
        # Don't hide a pending prompt or dismiss the Maps app opened by QA Home.
        if key != "home":
            rows.append(act(P + "returntohomescreen", {}))
        rows.extend([act(P + "exit", {}), condition(group, 2)])
    rows.append(act(P + "showresult", {"Text": text("Неизвестная кнопка. Обнови виджет через Updater.")}))
    wf = workflow(rows, 59511, 463140863)
    wf.update(WFWorkflowInputContentItemClasses=["WFStringContentItem"], WFWorkflowHasShortcutInputVariables=True)
    return wf


if __name__ == "__main__":
    build(NAME, home_workflow())
