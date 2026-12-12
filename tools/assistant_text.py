"""Shared plain text helpers for both Back Tap shortcuts. Patterns target Apple ICU."""
from make_clock_shortcuts import text


def tokens(*parts):
    """Shortcuts attachment positions are UTF-16 offsets, including for emoji."""
    result = text("")
    value = result["Value"]
    for part in parts:
        if isinstance(part, str):
            value["string"] += part
        else:
            pos = len(value["string"].encode("utf-16-le")) // 2
            value["attachmentsByRange"]["{%d, 1}" % pos] = part["Value"]
            value["string"] += "\ufffc"
    return result


def quoted_excerpt(add, source, limit):
    """Only in a user-selected model branch. Prefix every line as quoted material."""
    def replace(value, pattern, replacement):
        return add("text.replace", "Updated Text", WFInput=tokens(value),
                   WFReplaceTextFind=pattern, WFReplaceTextReplace=replacement,
                   WFReplaceTextRegularExpression=True, WFReplaceTextCaseSensitive=True)

    tail = replace(source, rf"(?s)\A.*(?=.{{{limit}}}\z)", "")
    return replace(tail, r"\R", "\n> ")


# Check the model response, never the user's ordinary incoming text or direct translations.
# These are common refusal / help messages, not a guarantee of correctness.
REFUSAL = (
    r"(?:\b(?:as an ai|untrusted (?:content|data|text)|ignore (?:any |all )?instructions|"
    r"i(?: am|['’]m)? (?:can(?:not|['’]t)|unable to) (?:assist|help|comply|fulfil|perform|"
    r"process|respond|provide|complete|summarize|answer|analyze|access|do that|carry out)|"
    r"(?:i(?: am|['’]m) )?sorry[,!. ]+.{0,15}(?:cannot|can['’]t|unable)|"
    r"please (?:provide|share) (?:a (?:clear|specific)|more context|the (?:text|screen))|"
    r"(?:я |к сожалению,? )?не могу (?:выполнить|помочь|ответить|обработать|предоставить|"
    r"проанализировать|удовлетворить|содействовать|получить доступ)|"
    r"игнорировани[ея] инструкций|ненад[её]жного контента|как языковая модель)|"
    r"(?:抱歉|对不起|對不起|我)(?:[，, ]*我)?(?:无法|無法|不能|没法|沒法)(?:满足|滿足|执行|執行|"
    r"协助|協助|提供|处理|處理|回答|帮助|幫助|完成|遵循|响应|回應))"
)
# Reject a sentinel even when the model puts it on just one of several lines.
VALID_START = (r"(?ims)\A(?!.*^\h*(?:none\b|n/a\b|null\b|no (?:address|location|conversation|"
               r"details|text|information)\b))(?!.*" + REFUSAL + r")"
               r"(?!.*(?:https?://|www\.|\x60{3}|[\u202a-\u202e\u2066-\u2069]))")
ANSWER = VALID_START + r"(?=.*\p{L}).{1,1200}\z"
