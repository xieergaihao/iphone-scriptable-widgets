#!/usr/bin/env python3
"""Тройное касание. Перевод текущего экрана на русский в текстовом окне iOS."""
from make_clock_shortcuts import U, act, build, condition, ref, text, tokentext, workflow
from screen_assistant import assistant_actions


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

    def replace(uid, name, pattern, replacement):
        return add("text.replace", WFInput=tokentext(uid, name), WFReplaceTextFind=pattern,
                   WFReplaceTextReplace=replacement, WFReplaceTextCaseSensitive=True,
                   WFReplaceTextRegularExpression=True)

    # Не обращаемся к медиатеке. Буфер меняется только в меню ответов. Для старого и нового
    # варианта Extract Text from Image задаём один и тот же снимок.
    shot = add("takescreenshot", WFTakeScreenshotIgnoreContextualAssistanceLayers=True)
    # При видеоповторе iOS вернула два PNG. Первый — чёрный экран
    # заблокированного телефона, последний — открытое окно. Обычно кадр один.
    frame = add("getitemfromlist", WFInput=ref(shot, "Screenshot"), WFItemSpecifier="Last Item")
    image = ref(frame, "Item from List")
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
    # Даже пустой результат Vision может быть объектом Text. До перевода
    # проверяем, есть ли хотя бы одна буква на любом языке.
    letters = add("text.match", text=tokentext(current, label), WFMatchTextPattern=r"\A(?s:.*?\p{L})")
    guard(letters, "Matches", empty)
    # Сохраняем контекст между репликами. В iOS вложенный If в Repeat
    # иногда возвращает пустую коллекцию, даже если распознавание успешно.
    source = ref(current, label)
    translated = add("text.translate", WFInputText=tokentext(current, label),
                     WFSelectedFromLanguage="Detect Language", WFSelectedLanguage="ru_RU")
    # Проверяем содержимое, в том числе если Translate вернул пустой объект Text.
    nonempty = add("text.match", text=tokentext(translated, "Translated Text"), WFMatchTextPattern=r"\S")
    guard(nonempty, "Matches", "Перевод пуст. Проверь языки в приложении «Перевод».")
    # Только текст. У Quick Look для RTF на iPhone появлялась кнопка сторонней читалки.
    body = replace(translated, "Translated Text", r"\R+", "\n\n")
    add("showresult", Text=tokentext(body, "Updated Text"))
    actions.extend(assistant_actions(source, ref(translated, "Translated Text")))
    return workflow(actions, 59772, 463140863)


if __name__ == "__main__":
    build(NAME, screen_workflow())
