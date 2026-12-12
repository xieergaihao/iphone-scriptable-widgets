"""Check the legacy QA Menu plist without launching Shortcuts or any child."""
import plistlib
import sys
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from make_home_menu import NAME, home_workflow

# Independent of the generator. A misrouted button could toggle the VPN.
EXPECTED = {
    'alarm': ('Будильник', 'QA Alarm'),
    'timer': ('Таймер', 'QA Timer'),
    'vpn': ('VPN', 'QA VPN'),
    'home': ('Домой', 'QA Home'),
}


def token(content):
    value = ({'string': content, 'attachmentsByRange': {}} if isinstance(content, str)
             else {'string': '\ufffc', 'attachmentsByRange': {'{0, 1}': content}})
    return {'WFSerializationType': 'WFTextTokenString', 'Value': value}


def variable(output):
    return {'Type': 'Variable', 'Variable': {
        'WFSerializationType': 'WFTextTokenAttachment', 'Value': output}}


def verify(wf):
    assert wf['WFWorkflowHasShortcutInputVariables']
    assert wf['WFWorkflowInputContentItemClasses'] == ['WFStringContentItem']
    actions = iter(wf['WFWorkflowActions'])
    seen = set()

    def take(op, capture=None, **params):
        row = next(actions, None)
        assert row and row['WFWorkflowActionIdentifier'] == 'is.workflow.actions.' + op, (op, row)
        actual = row['WFWorkflowActionParameters']
        if capture:
            uid = actual.get(capture)
            assert isinstance(uid, str) and uid and uid not in seen
            seen.add(uid)
            params[capture] = uid
        assert actual == params, (op, actual, params)
        return actual.get(capture)

    # Trace the input to the manual chooser or the unchanged widget key.
    src = take('gettext', 'UUID', WFTextActionText=token({'Type': 'ExtensionInput'}))
    incoming = {'Type': 'ActionOutput', 'OutputUUID': src, 'OutputName': 'Text'}
    empty = take('conditional', 'GroupingIdentifier', WFControlFlowMode=0,
                 WFInput=variable(incoming), WFCondition=101)
    chooser = take('choosefrommenu', 'GroupingIdentifier', WFControlFlowMode=0,
                   WFMenuPrompt='Что открыть?', WFMenuItems=[v[0] for v in EXPECTED.values()])
    for key, (label, _) in EXPECTED.items():
        take('choosefrommenu', GroupingIdentifier=chooser, WFControlFlowMode=1, WFMenuItemTitle=label)
        take('gettext', WFTextActionText=token(key))
    take('choosefrommenu', GroupingIdentifier=chooser, WFControlFlowMode=2)
    take('conditional', GroupingIdentifier=empty, WFControlFlowMode=1)
    take('gettext', WFTextActionText=token(incoming))
    end = take('conditional', 'UUID', GroupingIdentifier=empty, WFControlFlowMode=2)
    chosen = {'Type': 'ActionOutput', 'OutputUUID': end, 'OutputName': 'If Result'}

    # Only matched branches can call a child. No prompt follows a Home action.
    for key, (_, destination) in EXPECTED.items():
        branch = take('conditional', 'GroupingIdentifier', WFControlFlowMode=0,
                      WFInput=variable(chosen), WFCondition=4, WFConditionalActionString=key)
        take('nothing')
        take('runworkflow', 'UUID', WFWorkflow={'workflowName': destination})
        if key != 'home':
            take('returntohomescreen')
        take('exit')
        take('conditional', GroupingIdentifier=branch, WFControlFlowMode=2)
    take('showresult', Text=token('Неизвестная кнопка. Обнови виджет через Updater.'))
    assert next(actions, None) is None


def check_mutations(wf):
    def reject(label, mutate):
        changed = deepcopy(wf)
        rows = changed['WFWorkflowActions']
        params = [row['WFWorkflowActionParameters'] for row in rows]
        mutate(rows, params)
        try:
            verify(changed)
        except AssertionError:
            return
        raise AssertionError('Undetected mutation: ' + label)

    reject('premature Home', lambda rows, p: rows.insert(0, rows.pop(18)))
    reject('broken input', lambda rows, p: p[1].update(WFInput={}))
    reject('wrong menu item', lambda rows, p: p[3].update(WFMenuItemTitle='VPN'))
    reject('forced VPN', lambda rows, p: p[13].update(WFTextActionText=token('vpn')))
    reject('invalid End If', lambda rows, p: p[14].update(WFControlFlowMode=1))
    reject('wrong child', lambda rows, p: p[17]['WFWorkflow'].update(workflowName='QA VPN'))
    reject('unexpected arguments', lambda rows, p: p[17]['WFWorkflow'].update(input='vpn'))
    reject('cover Maps', lambda rows, p: rows.insert(-3, rows[18]))


if __name__ == '__main__':
    assert NAME == 'QA Menu'
    generated = plistlib.loads(plistlib.dumps(home_workflow(), fmt=plistlib.FMT_BINARY))
    verify(generated)
    check_mutations(generated)
    for path in sys.argv[1:]:
        verify(plistlib.loads(Path(path).read_bytes()))
    print('Legacy QA Menu: four routes, foreground prompts, Maps preserved, eight mutations rejected.')
