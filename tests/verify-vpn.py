"""Exercise the VPN menu on named fake profiles without making connections."""
import plistlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from make_vpn_shortcut import vpn_workflow


def simulate(workflow, names, choose=None):
    # Only simulate the routing preceding the status notification.
    results, actions, choices, branches = {}, [], [], [True]
    for action in workflow['WFWorkflowActions']:
        op = action['WFWorkflowActionIdentifier'].removeprefix('is.workflow.actions.')
        params = action['WFWorkflowActionParameters']
        def value(key):
            return results[params[key]['Value']['OutputUUID']]
        if op == 'conditional':
            mode = params['WFControlFlowMode']
            if mode == 0:
                n = results[params['WFInput']['Variable']['Value']['OutputUUID']]
                assert params['WFNumberValue'] == 1
                branches.append({2:n>1, 4:n==1}[params['WFCondition']])
            if mode == 1:
                branches[-1] = not branches[-1]
            if mode == 2:
                branches.pop()
            continue
        if not all(branches):
            continue
        if op == 'filter.vpns':
            assert params.get('WFContentItemInputParameter') == 'Library'
            assert not params.get('WFContentItemLimitEnabled')
            result = names
            if 'WFContentItemFilter' in params:
                f = params['WFContentItemFilter']['Value']
                assert f['WFActionParameterFilterPrefix'] == 0
                rows = f['WFActionParameterFilterTemplates']
                assert all(r['Property']=='Name' and r['Operator']==99 for r in rows)
                result = [n for n in names if any(r['Values']['String'] in n for r in rows)]
        elif op == 'count':
            result = len(value('Input'))
        elif op == 'choosefromlist':
            assert not params.get('WFChooseFromListActionSelectMultiple')
            choices = value('WFInput')
            if choose is None:
                break
            result = [choices[choose]]
        elif op == 'vpn.set':
            assert params['WFVPNOperation'] == 'Toggle'
            actions.extend(value('WFVPN'))
        elif op == 'delay':
            break
        else:
            raise ValueError(op)
        if 'UUID' in params:
            results[params['UUID']] = result
    return choices, actions


def check(wf):
    both = ['Happ Plus','Sota VPN']
    filters = wf['WFWorkflowActions'][0]['WFWorkflowActionParameters']['WFContentItemFilter']['Value']
    assert [row['Values']['String'] for row in filters['WFActionParameterFilterTemplates']] == ['Happ', 'Sota']
    assert simulate(wf, ['Office','Sota VPN HK']) == ([], ['Sota VPN HK'])
    for name in both:
        assert simulate(wf, ['Office', name]) == ([], [name])
    assert simulate(wf, both + ['Office'], 1) == (both, ['Sota VPN'])
    assert simulate(wf, both, 0) == (both, ['Happ Plus'])
    assert simulate(wf, both) == (both, [])
    assert simulate(wf, ['Office']) == (['Office'], [])
    assert simulate(wf, []) == ([], [])
    print('VPN checks passed for one, both, other, cancellation and no profiles.')


if __name__ == '__main__':
    check(vpn_workflow())
    for file in sys.argv[1:]:
        check(plistlib.loads(Path(file).read_bytes()))
