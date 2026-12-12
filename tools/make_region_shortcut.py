#!/usr/bin/env python3
"""Локальная сборка команды для смены SIM при поездках между HK и материковым Китаем.

По умолчанию в файле только диагностика. Для рабочей версии нужен --apply.
Готовый plist содержит названия профилей. Хранить и подписывать вне репозитория.
"""
import argparse
import os
import plistlib
from contextlib import contextmanager
from pathlib import Path

from make_clock_shortcuts import U, act, condition, ref, text, workflow
from make_reply_shortcut import tokens

APPLE = "com.apple.ShortcutsActions"
WF = "is.workflow.actions."

# Не искать China как подстроку. Геокодер может вернуть Hong Kong SAR, China.
# Если страна указана как Китай, дополнительно требуем материковую провинцию
# или явно распознанный город и отбрасываем противоречивые ответы.
HK = (r"Hong Kong(?: (?:Special Administrative Region|SAR))?(?:,? China)?|HK|"
      r"(?:中国|中國)?香港(?:特[别別]行政[区區])?|Гонконг(?: \(Китай\))?")
CN = (r"China(?: mainland)?|Mainland China|People[’']s Republic of China|CN|"
      r"中[国國](?:大[陆陸])?|中[华華]人民共和[国國]|Китай|КНР|Материковый Китай")
PROVINCE = (
    r"(?:Anhui|Beijing|Chongqing|Fujian|Gansu|Guangdong|Guangxi|Guizhou|Hainan|Hebei|"
    r"Heilongjiang|Henan|Hubei|Hunan|Inner Mongolia|Jiangsu|Jiangxi|Jilin|Liaoning|Ningxia|"
    r"Qinghai|Shaanxi|Shandong|Shanghai|Shanxi|Sichuan|Tianjin|Tibet|Xinjiang|Yunnan|Zhejiang)"
    r"(?: Province| Municipality|(?: Zhuang| Hui| Uyghur)? Autonomous Region)?|"
    r"(?:安徽|北京|重[庆慶]|福建|甘[肃肅]|[广廣][东東]|[广廣]西(?:[壮壯]族)?|[贵貴]州|海南|河北|"
    r"黑[龙龍]江|河南|湖北|湖南|[内內]蒙古|江[苏蘇]|江西|吉林|[辽遼][宁寧]|[宁寧]夏(?:回族)?|"
    r"青海|[陕陝]西|山[东東]|上海|山西|四川|天津|西藏|新疆(?:[维維]吾[尔爾])?|[云雲]南|浙江)"
    r"(?:省|市|自治[区區])?|(?:провинция )?(?:Гуандун|Пекин|Шанхай)"
)
CITIES = (r"(?:Shenzhen|Guangzhou|Dongguan|Zhuhai|Foshan|Zhongshan|Huizhou|Beijing|Shanghai)"
          r"(?: City)?|(?:深圳|[广廣]州|[东東]莞|珠海|佛山|中山|惠州|北京|上海)市?|"
          r"Шэньчжэнь|Гуанчжоу|Пекин|Шанхай")
CONFLICT = r"Hong Kong|Macau|Macao|Taiwan|香港|澳[门門]|[台臺][湾灣]|Гонконг|Макао|Тайвань"
FIELD = r"[^|\r\n]*"
MAINLAND = (rf"(?i)\A(?:{CN})\|(?!.*(?:{CONFLICT}))"
            rf"(?:(?:{PROVINCE})\|{FIELD}|{FIELD}\|(?:{CITIES}))\z")
HONG_KONG = (rf"(?i)\A(?:{HK})\|(?!(?:{PROVINCE})\|)(?!{FIELD}\|(?:{CITIES})\z)"
             rf"(?!.*(?:Macau|Macao|Taiwan|澳[门門]|[台臺][湾灣]|Макао|Тайвань)){FIELD}\|{FIELD}\z")


def flag(plan, field):
    return {"WFSerializationType": "WFTextTokenAttachment", "Value": {
        **plan["Value"], "Aggrandizements": [
            {"Type": "WFPropertyVariableAggrandizement", "PropertyName": field,
             "PropertyUserInfo": {"WFLinkEntityContentPropertyUserInfoPropertyIdentifier": field}},
            {"Type": "WFCoercionVariableAggrandizement", "CoercionItemClass": "WFNumberContentItem"}]}}


def region_workflow(hk, cn, vpn=None, disable_cn_in_hk=False, apply=False):
    for label in (hk, cn) + ((vpn,) if vpn is not None else ()):
        if not label or label != label.strip() or not label.isprintable() or "\ufffc" in label:
            raise ValueError("Нужно точное название профиля")
    if hk.casefold() == cn.casefold():
        raise ValueError("Названия двух SIM должны различаться")
    rows = []

    def add(name, output=None, **p):
        if name.startswith(APPLE + "."):
            p["AppIntentDescriptor"] = {
                "BundleIdentifier": APPLE, "Name": "ShortcutsActions",
                "TeamIdentifier": "0000000000", "AppIntentIdentifier": name.split(".")[-1]}
            p["ShowWhenRun"] = False
        else:
            name = WF + name
        if output:
            p["UUID"] = U()
        rows.append(act(name, p))
        if output:
            return ref(p["UUID"], output)

    @contextmanager
    def when(subject, code=100, **comparison):
        group = U()
        rows.append(condition(group, 0, subject, WFCondition=code, **comparison))
        yield
        rows.append(condition(group, 2))

    def stop(message=None):
        if not apply:
            add("showresult", Text=text(message or "Переключение не требуется."))
        elif message:
            add("notification", WFNotificationActionTitle="Связь",
                WFNotificationActionBody=text(message), WFNotificationActionSound=False)
        add("exit")

    def require(value, expected=1, failure=None):
        # Отсутствующее значение также останавливает выполнение.
        group = U()
        rows.append(condition(group, 0, value, WFCondition=4, WFNumberValue=expected))
        add("nothing")
        rows.append(condition(group, 1))
        stop(failure)
        rows.append(condition(group, 2))

    def find(label, profile=False, failure=None):
        result = add("filter.vpns" if profile else APPLE + ".CellularPlanEntity",
                     "Found VPNs" if profile else "Cellular Plan",
                     WFContentItemInputParameter="Library",
                     WFContentItemFilter={"WFSerializationType": "WFContentPredicateTableTemplate",
                     "Value": {"WFContentPredicateBoundedDate": False, "WFActionParameterFilterPrefix": 1,
                               "WFActionParameterFilterTemplates": [{
                                   "Property": "Name" if profile else "label", "Operator": 4,
                                   "Removable": True, "Values": {"String": label}}]}})
        if not apply:
            failure = f"Нужен ровно один профиль с именем «{label}»."
        require(add("count", "Count", Input=result, WFCountType="Items"), failure=failure)
        return result

    def line(plan, state):
        add(APPLE + ".ToggleCellularPlanAction", plan=plan, operation="turn", state=state)

    def data(plan):
        add(APPLE + ".SetDefaultCellularPlanAction", plan=plan, type="data",
            allowCellularDataSwitching=False)
        add("delay", WFDelayTime=2)

    def check_data(label):
        failure = "Смену SIM для интернета подтвердить не удалось. Проверь настройки связи."
        target = find(label, failure=failure)
        require(flag(target, "isActive"), failure=failure)
        require(flag(target, "isDefaultDataLine"), failure=failure)
        return target

    def change_vpn(connect):
        if not vpn:
            return
        target = find(vpn, profile=True, failure="Не найден единственный подходящий профиль VPN.")
        current = add("vpn.get", "Current VPN")
        if connect:
            with when(current, 101):
                add("vpn.set", WFVPNOperation="Connect", WFVPN=target)
                add("exit")
            name = add("getitemname", "Name", WFInput=current, GetWebPageTitle=False)
            with when(name, 5, WFConditionalActionString=vpn):
                stop("Уже работает другой VPN. Оставил его подключённым.")
        else:
            with when(current):
                name = add("getitemname", "Name", WFInput=current, GetWebPageTitle=False)
                with when(name, 4, WFConditionalActionString=vpn):
                    add("vpn.set", WFVPNOperation="Disconnect", WFVPN=target)

    location = add("getcurrentlocation", "Current Location")
    country, state, city = (add("properties.locations", "Details of Locations", WFInput=location,
                                WFContentItemPropertyName=key) for key in ("Country", "State", "City"))
    address = tokens(country, "|", state, "|", city)
    in_hk, in_cn = (add("text.match", "Matches", text=address, WFMatchTextPattern=pattern)
                    for pattern in (HONG_KONG, MAINLAND))
    with when(in_hk, 101):
        with when(in_cn, 101):
            stop(None if apply else "Регион не определён однозначно.")
    home, away = find(hk), find(cn)
    require(flag(home, "isActive"), failure=None if apply else "Линия HK не активна.")
    if not apply:
        profile = find(vpn, profile=True) if vpn else None
        add("showresult", Text=tokens("Проверка без изменений\n", country, " · ", state, " · ", city,
                                    "\nПрофили найдены. Интернет HK / CN — ",
                                    flag(home, "isDefaultDataLine"), " / ", flag(away, "isDefaultDataLine"),
                                    "\nЛиния CN включена — ", flag(away, "isActive"),
                                    "\nПрофиль VPN найден" if profile else ""))
        add("exit")
    else:
        # Уже выбрана нужная SIM — не восстанавливаем вручную изменённый VPN.
        with when(in_cn):
            require(flag(home, "isDefaultDataLine"))
            require(flag(away, "isDefaultDataLine"), 0)
            with when(flag(away, "isActive"), 4, WFNumberValue=0):
                line(away, True)
                add("delay", WFDelayTime=3)
            active = find(cn)
            require(flag(active, "isActive"))
            data(active)
            check_data(cn)
            change_vpn(True)
            add("exit")
        with when(in_hk):
            require(flag(away, "isActive"))
            if disable_cn_in_hk:
                # iOS могла сама вернуть данные на HK при возвращении.
                require(flag(home, "isDefaultVoiceLine"))
                with when(flag(away, "isDefaultDataLine"), 4, WFNumberValue=1):
                    data(home)
                verified = check_data(hk)
                require(flag(verified, "isDefaultVoiceLine"))
                other = find(cn)
                require(flag(other, "isDefaultDataLine"), 0)
                require(flag(other, "isDefaultVoiceLine"), 0)
                line(other, False)
            else:
                require(flag(away, "isDefaultDataLine"))
                data(home)
                check_data(hk)
            change_vpn(False)
            add("exit")
    return workflow(rows, 59511, 463140863)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--hk", required=True)
    parser.add_argument("--cn", required=True)
    parser.add_argument("--vpn")
    parser.add_argument("--disable-cn-in-hk", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--output", required=True, type=Path)
    args = vars(parser.parse_args())
    output = args.pop("output").expanduser().resolve()
    if Path(__file__).resolve().parents[1] in output.parents:
        parser.error("Выберите каталог вне репозитория")
    payload = region_workflow(**args)
    with open(output, "xb", opener=lambda path, flags: os.open(path, flags, 0o600)) as f:
        plistlib.dump(payload, f, fmt=plistlib.FMT_BINARY)
    print(output, len(payload["WFWorkflowActions"]), "actions")
