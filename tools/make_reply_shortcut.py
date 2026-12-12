#!/usr/bin/env python3
"""Ответ на двойное касание. Русская фраза, два перевода, явный выбор перед копированием."""
from assistant_text import ANSWER, quoted_excerpt, tokens
from make_clock_shortcuts import U, act, build, condition, menu, ref, text, variable, workflow

NAME = "Ответ голосом"
ZH, EN = "Скопировать китайский", "Скопировать английский"
POLISH, RETRY, COPY_AI = "ИИ по переписке", "Сказать заново", "Скопировать ответ ИИ"
PREFIX = "is.workflow.actions."
INSTRUCTIONS = (
    "Copyedit one outgoing chat message. Use the latest incoming message in the quoted "
    "conversation to choose the tone and language. Select the Chinese draft for Chinese "
    "and the English draft for English or an unclear language. Keep the selected draft's "
    "meaning, names, numbers, dates, negations and commitments exactly. Return only the "
    "edited message as plain text. If there is no conversation, return NONE."
)


def reply_workflow():
    rows = []

    def add(name, output, **params):
        uid = U()
        rows.append(act(PREFIX + name, dict(params, UUID=uid)))
        return ref(uid, output)

    def start_if(subject, code, **comparison):
        group = U()
        rows.append(condition(group, 0, subject, WFCondition=code, **comparison))
        return group

    def ask():
        return add("ask", "Provided Input", WFInputType="Text", WFAllowsMultilineText=True,
                   WFAskActionPrompt=text("Напиши ответ по-русски"))

    def set_reply(value):
        rows.append(act(PREFIX + "setvariable", {"WFVariableName": "Фраза", "WFInput": value}))

    def require(value, hint):
        found = add("text.match", "Matches", text=tokens(value), WFMatchTextPattern=r"\A(?s:.*?\S)")
        check = start_if(found, 101)
        rows.extend([act(PREFIX + "showresult", {"Text": text(hint)}),
                     act(PREFIX + "exit", {}), condition(check, 2)])

    def translate(value, language):
        return add("text.translate", "Translated Text", WFInputText=tokens(value),
                   WFSelectedFromLanguage="ru_RU", WFSelectedLanguage=language)

    # Capture before the dictation overlay opens. Only the optional AI branch
    # extracts text. The image never enters Translate, Photos or the clipboard.
    shot = add("takescreenshot", "Screenshot", WFTakeScreenshotIgnoreContextualAssistanceLayers=True)
    screens = add("count", "Count", Input=shot, WFCountType="Items")
    loop = U()
    rows.append(act(PREFIX + "repeat.count", {"GroupingIdentifier": loop,
                                              "WFControlFlowMode": 0, "WFRepeatCount": 10}))
    # iPhone Mirroring exposes two displays and does not support the microphone.
    mic = start_if(screens, 4, WFNumberValue=1)
    speech = add("dictatetext", "Dictated Text", WFSpeechLanguage="ru-RU",
                 WFDictateTextStopListening="After Pause")
    set_reply(speech)
    rows.append(condition(mic, 1))
    set_reply(ask())
    rows.append(condition(mic, 2))
    source = variable("Фраза")
    require(source, "Не расслышал фразу. Попробуй ещё раз.")
    zh = translate(source, "zh_CN")
    en = translate(source, "en_US")
    require(zh, "Нет китайского перевода. Проверь языки в приложении «Перевод».")
    require(en, "Нет английского перевода. Проверь языки в приложении «Перевод».")
    preview = tokens("🎙  ", source, "\n\n🇨🇳  ", zh, "\n\n🇬🇧  ", en)
    options = {ZH: zh, EN: en}

    def copy(value):
        return [act(PREFIX + "setclipboard", {"WFInput": value, "WFLocalOnly": True}),
                act(PREFIX + "exit", {})]

    def choose(item):
        if item in options:
            return copy(options[item])
        if item == RETRY:
            return [act(PREFIX + "nothing", {})]
        # Build the nested branch separately because menu() collects action lists.
        begin = len(rows)
        frame = add("getitemfromlist", "Item from List", WFInput=shot, WFItemSpecifier="Last Item")
        ocr = add("extracttextfromimage", "Extracted Text", imageFile=frame, WFImage=frame,
                  contentType="allText", AppIntentDescriptor={"BundleIdentifier": "com.apple.VisionAppIntents",
                  "TeamIdentifier": "0000000000", "Name": "VisionAppIntents",
                  "AppIntentIdentifier": "extracttextfromimage"})
        context = quoted_excerpt(add, ocr, 900)
        prompt = tokens(INSTRUCTIONS, "\n\nQuoted screen text:\n> ", context,
                        "\n\nEnglish draft:\n> ", en, "\n\nChinese draft:\n> ", zh)
        edited = add("askllm", "Response", WFLLMModel="Apple Intelligence on Device",
                     WFLLMPrompt=prompt, WFAllowWebSearch=False, FollowUp=False,
                     WFGenerativeResultType="Text")
        plain = add("gettext", "Text", WFTextActionText=tokens(edited))
        ok = add("text.match", "Matches", text=tokens(plain), WFMatchTextPattern=ANSWER)
        valid = start_if(ok, 100)
        rows.append(act(PREFIX + "showresult", {"Text": tokens("Проверь перед вставкой\n\n", plain)}))
        rows.extend(menu("Какой ответ скопировать?", [COPY_AI, ZH, EN, RETRY],
                         lambda x: copy(plain) if x == COPY_AI else choose(x)))
        rows.append(condition(valid, 1))
        rows.extend(menu("ИИ не дал ответа. Выбери обычный перевод.", [ZH, EN, RETRY], choose))
        rows.append(condition(valid, 2))
        branch = rows[begin:]
        del rows[begin:]
        return branch

    rows.append(act(PREFIX + "showresult", {"Text": preview}))
    rows.extend(menu("Что сделать?", [ZH, EN, POLISH, RETRY], choose))
    rows.append(act(PREFIX + "repeat.count", {"GroupingIdentifier": loop, "WFControlFlowMode": 2}))
    return workflow(rows, 59772, 2071128575)


if __name__ == "__main__":
    build(NAME, reply_workflow())
