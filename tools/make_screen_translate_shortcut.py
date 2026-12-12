#!/usr/bin/env python3
"""Тройное касание. Перевод текущего экрана на русский для чтения в Quick Look."""
from make_clock_shortcuts import U, act, build, condition, ref, text, tokentext, variable, workflow


NAME = "Перевод экрана"
# ICU / NSRegularExpression. Пустая строка остаётся границей даже до склейки
# переносов. Не удаляем часы внутри диалога, цены, имена и подписи к сообщениям.
CLEANUP = [
    (r"\r\n?|[\u2028\u2029]", "\n"),
    (r"[\u200b\ufeff]", ""),
    (r"(?m)^\h+|\h+$", ""),
    (r"\A\n*\d{1,2}:\d{2}(?:\h+(?:[45]G|LTE|Wi-Fi|\d{1,3}%|[▮●]+))*\n", ""),
    (r"(?i)\n(?:type a message[.…]*|message[.…]*|сообщение[.…]*|输入消息[。…]*|輸入訊息[。…]*)\n*\z", ""),
    (r"(?m)^([^\n]{18,}[\p{Latin}\p{Cyrillic},])\n(?=[\p{Ll}])", "$1 "),
    (r"(?m)^([^\n]{8,}[\p{Han}\p{Hiragana}\p{Katakana}，、])\n(?=[\p{Han}\p{Hiragana}\p{Katakana}])", "$1"),
    (r"\n{2,}", "\n"),
    (r"\A\s+|\s+\z", ""),
]

# Пропускаем перевод уже русских реплик, времени и чисел. Короткий ответ на
# другом языке не задаёт язык для остальных сообщений многоязычной переписки.
NEEDS_TRANSLATION = r"(?=\p{L})[^А-Яа-яЁё]"
HTML_START = (
    '<html><head><meta charset="utf-8"><style>'
    'body{margin:0;font-family:-apple-system,Helvetica,Arial,sans-serif}'
    'p{font-size:22pt;line-height:1.32;margin:0 0 15pt;overflow-wrap:anywhere}'
    '</style></head><body><p>'
)
HTML_END = '</p></body></html>'
# Только текст из перевода может попасть в документ. Разметка, в том числе
# теги картинок и ссылок из чата, должна отображаться буквально.
ESCAPE = [("&", "&amp;"), ("<", "&lt;"), (">", "&gt;")]


def wrap(token, before="", after=""):
    pos = len(before.encode("utf-16-le")) // 2
    return {"WFSerializationType": "WFTextTokenString", "Value": {
        "string": before + "\ufffc" + after,
        "attachmentsByRange": {"{%d, 1}" % pos: token["Value"]},
    }}


def screen_workflow():
    actions = []

    def add(identifier, **fields):
        uid = U()
        actions.append(act("is.workflow.actions." + identifier, {"UUID": uid, **fields}))
        return uid

    def guard(uid, name, message):
        group = U()
        actions.extend([condition(group, 0, ref(uid, name), WFCondition=101),
                        act("is.workflow.actions.showresult", {"Text": text(message)}),
                        act("is.workflow.actions.exit", {}), condition(group, 2)])

    def replace(uid, name, pattern, replacement, regex=True):
        return add("text.replace", WFInput=tokentext(uid, name), WFReplaceTextFind=pattern,
                   WFReplaceTextReplace=replacement, WFReplaceTextCaseSensitive=True,
                   WFReplaceTextRegularExpression=regex)

    # Не обращаемся ни к медиатеке, ни к буферу обмена. Для старого и нового
    # варианта Extract Text from Image задаём один и тот же снимок.
    shot = add("takescreenshot", WFTakeScreenshotIgnoreContextualAssistanceLayers=True)
    image = ref(shot, "Screenshot")
    ocr = add("extracttextfromimage", imageFile=image, WFImage=image, contentType="allText",
              AppIntentDescriptor={"BundleIdentifier": "com.apple.VisionAppIntents",
                                   "TeamIdentifier": "0000000000", "Name": "VisionAppIntents",
                                   "AppIntentIdentifier": "extracttextfromimage"})
    empty = "Не удалось прочитать текст. Открой сообщение целиком и повтори тройное касание."
    guard(ocr, "Extracted Text", empty)
    current = add("text.combine", text=tokentext(ocr, "Extracted Text"),
                  WFTextSeparator="New Lines", ShowWhenRun=False)
    label = "Combined Text"
    for pattern, replacement in CLEANUP:
        current = replace(current, label, pattern, replacement)
        label = "Updated Text"
    guard(current, label, empty)
    lines = add("text.split", text=tokentext(current, label), WFTextSeparator="New Lines", ShowWhenRun=False)
    loop, branch = U(), U()
    actions.append(act("is.workflow.actions.repeat.each", {
        "GroupingIdentifier": loop, "WFControlFlowMode": 0, "WFInput": ref(lines, "Split Text")}))
    line = wrap(variable("Repeat Item"))
    letters = add("text.match", text=line, WFMatchTextPattern=NEEDS_TRANSLATION,
                  WFMatchTextCaseSensitive=True, ShowWhenRun=False)
    actions.append(condition(branch, 0, ref(letters, "Matches"), WFCondition=100))
    add("text.translate", WFInputText=line, WFSelectedFromLanguage="Detect Language",
        WFSelectedLanguage="ru_RU")
    actions.append(condition(branch, 1))
    add("gettext", WFTextActionText=line)
    branch_end = condition(branch, 2)
    branch_end["WFWorkflowActionParameters"]["UUID"] = U()
    actions.append(branch_end)
    results = add("repeat.each", GroupingIdentifier=loop, WFControlFlowMode=2)
    guard(results, "Repeat Results", "Перевод пуст. Проверь доступность языков в приложении «Перевод».")
    current = add("text.combine", text=tokentext(results, "Repeat Results"),
                  WFTextSeparator="New Lines", ShowWhenRun=False)
    label = "Combined Text"
    for char, entity in ESCAPE:
        current = replace(current, label, char, entity, regex=False)
        label = "Updated Text"
    body = replace(current, label, r"[\r\n\u2028\u2029]+", "</p><p>")
    page = add("gettext", WFTextActionText=wrap(ref(body, "Updated Text"), HTML_START, HTML_END))
    rich = add("getrichtextfromhtml", WFHTML=ref(page, "Text"))
    add("previewdocument", WFInput=ref(rich, "Rich Text from HTML"), WFQuickLookActionFullScreen=True)
    return workflow(actions, 59772, 463140863)


if __name__ == "__main__":
    build(NAME, screen_workflow())
