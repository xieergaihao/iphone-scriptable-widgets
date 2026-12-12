"""Optional text actions after the Russian preview. Never send a reply or a screenshot."""
from make_clock_shortcuts import U, act, condition, menu, ref, text
from assistant_text import ANSWER, VALID_START, quoted_excerpt, tokens
from screen_calendar import calendar_actions

P = "is.workflow.actions."
DONE, REPLY, EXPLAIN, MAP, EVENT, NOTE = (
    "Готово", "Предложить ответ", "Разобрать экран", "Открыть место", "В календарь", "Запомни это")
SAVE, CANCEL = "Сохранить в Заметки", "Отмена"
NOTES = "com.apple.mobilenotes.SharingExtension"
RESPONSE = (
    "Write three short reply options for the last incoming chat message in the quoted text. "
    "Use the sender's language and script. Acknowledge, clarify or defer, without commitments, "
    "payments or personal details. Output three different lines, one per option, up to 80 "
    "characters each, without labels. For a non-chat screen output NONE.")
SUMMARY = (
    "Summarize the quoted screen text in up to four short English sentences. "
    "Include only visible facts. Keep amounts, dates, times and names exact. "
    "Distinguish suggestions from confirmed plans. For an error explain what failed. "
    "Omit private identifiers and codes. If there is no useful content, output NONE.")
ADDRESS = (
    "Extract one destination from the quoted text. Copy the exact address, venue or station "
    "as it appears, on one line. For a missing or ambiguous place output NONE.")
# A malformed response cannot select a different item or become a Maps link.
_LINE = r"[^\r\n\u0085\u2028\u2029]"
_DRAFT = rf"(?={_LINE}*\p{{L}}){_LINE}{{1,160}}"
TRIPLE = VALID_START + rf"{_DRAFT}\n{_DRAFT}\n{_DRAFT}\z"
PLACE = (VALID_START + r"(?!\s*[a-z][a-z0-9+.\-]*:|.*(?:://|@))(?=.*\p{L})"
         r"[^\r\n\u0085\u2028\u2029<>]{2,180}\z")


def stop():
    return [act(P + "exit", {})]


class Branch(list):
    def add(self, name, output, **params):
        uid = U()
        self.append(act(P + name, dict(params, UUID=uid)))
        return ref(uid, output)

    def replace(self, value, pattern, replacement=""):
        return self.add("text.replace", "Updated Text", WFInput=tokens(value),
                        WFReplaceTextFind=pattern, WFReplaceTextReplace=replacement,
                        WFReplaceTextRegularExpression=True, WFReplaceTextCaseSensitive=True)

    def require(self, value, pattern, message):
        found = self.add("text.match", "Matches", text=tokens(value), WFMatchTextPattern=pattern)
        group = U()
        self.extend([condition(group, 0, found, WFCondition=101),
                     act(P + "showresult", {"Text": text(message) if isinstance(message, str) else message}),
                     *stop(), condition(group, 2)])

    def edit(self, value, prompt, multiline=True):
        return self.add("ask", "Provided Input", WFInputType="Text", WFAllowsMultilineText=multiline,
                        WFAskActionPrompt=text(prompt), WFAskActionDefaultAnswer=tokens(value))

    def model(self, instructions, source):
        result = self.add("askllm", "Response", WFLLMModel="Apple Intelligence on Device",
                          WFLLMPrompt=tokens(instructions, "\n\nQuoted screen text:\n> ", source),
                          WFAllowWebSearch=False, FollowUp=False, WFGenerativeResultType="Text")
        plain = self.add("gettext", "Text", WFTextActionText=tokens(result))
        return self.replace(plain, r"\A\s+|\s+\z")

    def russian(self, value):
        return self.add("text.translate", "Translated Text", WFInputText=tokens(value),
                        WFSelectedFromLanguage="Detect Language", WFSelectedLanguage="ru_RU")

    def replies(self, source):
        value = self.model(RESPONSE, source)
        lines = self.replace(value, r"\h*(?:\R\h*)+", "\n")
        clean = self.replace(lines, r"(?m)^(?:[-*•]|[1-3][).、])\h*", "")
        self.require(clean, TRIPLE, "Не получилось подобрать три ответа. Открой последние реплики целиком.")
        split = self.add("text.split", "Split Text", text=tokens(clean), WFTextSeparator="New Lines")
        choices, preview = {}, []
        for i in range(1, 4):
            draft = self.add("getitemfromlist", "Item from List", WFInput=split,
                             WFItemSpecifier="Item At Index", WFItemIndex=i)
            choices[f"Скопировать {i}"] = draft
            russian = self.russian(draft)
            self.require(russian, ANSWER, "Не получилось проверить перевод ответа. Буфер не изменён.")
            preview.extend([f"{i}. ", russian, "\n", draft, "\n\n"])
        # iOS does not scroll long menu prompts and can hide every choice.
        self.append(act(P + "showresult", {"Text": tokens(*preview[:-1])}))
        self.extend(menu("Какой ответ скопировать?", [*choices, CANCEL], lambda item: stop() if item == CANCEL else [
            act(P + "setclipboard", {"WFInput": choices[item], "WFLocalOnly": True}), *stop()]))

    def explain(self, source, translated):
        summary = self.model(SUMMARY, source)
        fallback = tokens("Разбор недоступен. Вот перевод экрана.\n\n", translated)
        # Catch refusals both in the original response and in its translation.
        self.require(summary, ANSWER, fallback)
        russian = self.russian(summary)
        self.require(russian, ANSWER, fallback)
        self.extend([act(P + "showresult", {"Text": tokens(russian)}), *stop()])

    def place(self, source, original):
        place = self.model(ADDRESS, source)
        error = "Не нашёл однозначного адреса на экране. Карты не открыты."
        self.require(place, PLACE, error)
        # The suggestion must appear literally in OCR. Never compile model text as a regex.
        compact = self.replace(original, r"\s+", "")
        needle = self.replace(place, r"\s+", "")
        group = U()
        self.extend([condition(group, 0, compact, WFCondition=99, WFConditionalActionString=tokens(needle)),
                     act(P + "nothing", {}), condition(group, 1),
                     act(P + "showresult", {"Text": text(error)}), *stop(), condition(group, 2)])
        checked = self.edit(place, "Проверь место для поиска в Картах", multiline=False)
        self.require(checked, PLACE, "Нужен один адрес или название места без ссылок.")
        self.extend([act(P + "searchmaps", {"WFInput": checked, "WFSearchMapsActionApp": "Maps"}), *stop()])

    def note(self, source, translated):
        versions = {"Русский перевод": translated, "Исходный текст": source}
        options = menu("Что запомнить?", [*versions, CANCEL], lambda item: stop() if item == CANCEL else [
            act(P + "gettext", {"WFTextActionText": tokens(versions[item])})])
        uid = U()
        options[-1]["WFWorkflowActionParameters"]["UUID"] = uid
        self.extend(options)
        edited = self.edit(ref(uid, "Menu Result"), "Поправь текст заметки")
        self.require(edited, r"\S", "Пустая заметка не сохранена.")
        create = act(NOTES, {"contents": tokens(edited), "interpretAsMarkdown": False, "OpenWhenRun": True,
                             "AppIntentDescriptor": {"BundleIdentifier": "com.apple.Notes",
                                "AppIntentIdentifier": "CreateNoteLinkAction",
                                "TeamIdentifier": "0000000000", "Name": "Notes"}})
        self.extend(menu("Сохранить текст?", [SAVE, CANCEL], lambda item: [create, *stop()] if item == SAVE else stop()))


def assistant_actions(source, translated):
    def choose(item):
        if item == DONE:
            return stop()
        branch = Branch()
        if item == NOTE:
            # Notes get the complete text, never the image or the shorter model input.
            branch.note(source, translated)
        else:
            excerpt = quoted_excerpt(branch.add, source, 1400)
            if item == EVENT:
                branch.extend(calendar_actions(excerpt))
            elif item == REPLY:
                branch.replies(excerpt)
            elif item == EXPLAIN:
                branch.explain(excerpt, translated)
            elif item == MAP:
                branch.place(excerpt, source)
        return branch

    return menu("Что сделать?", [DONE, REPLY, EXPLAIN, MAP, EVENT, NOTE], choose)
