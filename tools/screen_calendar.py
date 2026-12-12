"""Отдельная ветка тройного тапа. В календаре всё подтверждает пользователь."""
from make_clock_shortcuts import U, act, condition, menu, ref, text, variable
from assistant_text import tokens

PREFIX = "is.workflow.actions."
STAMP = "yyyy-MM-dd HH:mm"
# Только одна строка с четырьмя полями. В названии нужна хотя бы одна буква или цифра.
PLAIN = r"[^|\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>`*\[\]]"
LINE = (r"\A(NEW|MOVE)\|(20[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01]) "
        r"(?:[01][0-9]|2[0-3]):[0-5][0-9])\|"
        r"(?!(?i:\h*NONE\h*)\|)(?=" + PLAIN + r"{0,79}[\p{L}\p{N}])"
        r"(" + PLAIN + r"{1,80})\|(" + PLAIN + r"{0,150})\z")
PROMPT = (
    "Find one confirmed future appointment or booking in the quote. "
    "Return NONE for proposals, questions, cancellations, unclear dates or times, "
    "another time zone or a relative date without a dated message. "
    "Otherwise return one plain line: NEW|YYYY-MM-DD HH:mm|short title|place. "
    "For a reschedule use MOVE and the new time. Leave missing place blank. "
    "Use local 24-hour time. Current local time: "
)


def calendar_actions(source):
    rows = []

    def add(name, output, **params):
        uid = U()
        rows.append(act(PREFIX + name, dict(params, UUID=uid)))
        return ref(uid, output)

    def fmt(value):
        return add("format.date", "Formatted Date", WFDate=tokens(value),
                   WFDateFormatStyle="Custom", WFDateFormat=STAMP, WFLocale="en_US_POSIX")

    def stop_if_missing(value, message):
        group = U()
        rows.extend([condition(group, 0, value, WFCondition=101),
                     act(PREFIX + "showresult", {"Text": text(message)}),
                     act(PREFIX + "exit", {}), condition(group, 2)])

    def day_events(date):
        return add("getupcomingevents", "Events", WFDateSpecifier="Specified Day",
                   WFSpecifiedDate=tokens(date), WFGetUpcomingItemCount=100)

    def select_event(events, prompt):
        uid = U()
        return [act(PREFIX + "choosefromlist", {"WFInput": events, "UUID": uid,
                "WFChooseFromListActionPrompt": prompt, "WFChooseFromListActionSelectMultiple": False}),
                act(PREFIX + "showincalendar", {"WFEvent": ref(uid, "Chosen Item")}),
                act(PREFIX + "exit", {})]

    now = fmt(add("date", "Date", WFDateActionMode="Current Date"))
    answer = add("askllm", "Response", WFLLMModel="Apple Intelligence on Device",
                 WFLLMPrompt=tokens(PROMPT, now, "\n\nQuoted screen text:\n> ", source),
                 WFAllowWebSearch=False, FollowUp=False, WFGenerativeResultType="Text")
    matched = add("text.match", "Matches", text=tokens(answer), WFMatchTextPattern=LINE,
                  WFMatchTextCaseSensitive=True)
    stop_if_missing(matched, "Не вижу подтверждённой встречи с точной датой и временем. "
                    "Открой сообщение с подтверждением целиком. В календаре ничего не изменилось.")

    def field(index):
        return add("text.replace", "Updated Text", WFInput=tokens(answer), WFReplaceTextFind=LINE,
                   WFReplaceTextReplace="$" + str(index), WFReplaceTextRegularExpression=True,
                   WFReplaceTextCaseSensitive=True)

    kind, stamp, title, place = (field(n) for n in range(1, 5))
    proposed = add("date", "Date", WFDateActionMode="Specified Date", WFDateActionDate=tokens(stamp))
    valid = add("text.match", "Matches", text=tokens(fmt(proposed)),
                WFMatchTextPattern=tokens(r"\A", stamp, r"\z"))
    stop_if_missing(valid, "Дата распознана неоднозначно. Проверь исходное сообщение.")
    start = add("ask", "Provided Input", WFInputType="Date and Time",
                WFAskActionPrompt=tokens("Проверь дату и местное время\n", title, "\n", stamp, "\n", place),
                WFAskActionDefaultAnswerDateAndTime=tokens(proposed))

    # За время ручной правки начало могло пройти. Проверяем до чтения календаря.
    current = add("date", "Date", WFDateActionMode="Current Date")
    seconds = add("gettimebetweendates", "Time Between Dates", WFTimeUntilUnit="Seconds",
                  WFTimeUntilFromDate=tokens(current), WFInput=tokens(start))
    future = U()
    rows.extend([condition(future, 0, seconds, WFCondition=2, WFNumberValue=0),
                 act(PREFIX + "nothing", {}), condition(future, 1),
                 act(PREFIX + "showresult", {"Text": text("Выбери время в будущем. Календарь не изменён.")}),
                 act(PREFIX + "exit", {}), condition(future, 2)])

    # При переносе открываем исходную запись, в том числе в другой день.
    # Даже при пустом поиске не переходим к созданию нового события.
    move = U()
    rows.append(condition(move, 0, kind, WFCondition=4, WFConditionalActionString="MOVE"))
    old = add("ask", "Provided Input", WFInputType="Date", WFAskActionDefaultAnswerDate=tokens(start),
              WFAskActionPrompt=tokens("На какой день была старая запись?\nНовое время — ", start))
    original = day_events(old)
    stop_if_missing(original, "За выбранный день запись не найдена. Новое событие не создано.")
    rows.extend(select_event(original, tokens("Открой исходную запись и перенеси на ", start)))
    rows.append(condition(move, 2))

    # Проверяем дату уже после ручной поправки. При совпадении минуты
    # предлагаем открыть событие и никогда не создаём ещё одно автоматически.
    events = day_events(start)
    some, loop, same = U(), U(), U()
    rows.append(condition(some, 0, events, WFCondition=100))
    key = fmt(start)
    rows.append(act(PREFIX + "repeat.each", {"GroupingIdentifier": loop,
                     "WFControlFlowMode": 0, "WFInput": events}))
    event = variable("Repeat Item")
    previous = add("properties.calendarevents", "Details of Calendar Events", WFInput=event,
                   WFContentItemPropertyName="Start Date")
    coincides = add("text.match", "Matches", text=tokens(fmt(previous)),
                    WFMatchTextPattern=tokens(r"\A", key, r"\z"))
    rows.append(condition(same, 0, coincides, WFCondition=100))
    # Заголовок меню iOS не прокручивается. Список событий показываем в отдельном выборе.
    rows.extend(menu(tokens("На это время уже есть запись\n", key),
                     ["Открыть запись", "Закрыть"], lambda item:
                     [act(PREFIX + "showincalendar", {"WFEvent": event}), act(PREFIX + "exit", {})]
                     if item == "Открыть запись" else [act(PREFIX + "exit", {})]))
    rows.extend([condition(same, 2), act(PREFIX + "repeat.each", {
        "GroupingIdentifier": loop, "WFControlFlowMode": 2})])
    rows.extend(menu("В этот день уже есть события", ["Выбрать существующее", "Новая встреча"],
                     lambda item: select_event(events, text("Какую запись открыть?"))
                     if item == "Выбрать существующее" else [act(PREFIX + "nothing", {})]))
    rows.append(condition(some, 2))
    end = add("adjustdate", "Adjusted Date", WFDate=tokens(start), WFAdjustOperation="Add",
              WFDuration={"WFSerializationType": "WFQuantityFieldValue", "Value": {"Magnitude": 60, "Unit": "min"}})
    rows.append(act(PREFIX + "addnewevent", {
        "WFCalendarItemTitle": tokens(title), "WFCalendarItemLocation": tokens(place),
        "WFCalendarItemStartDate": tokens(start), "WFCalendarItemEndDate": tokens(end),
        "WFAlertTime": "1 hour before", "ShowWhenRun": True}))
    rows.append(act(PREFIX + "exit", {}))
    return rows
