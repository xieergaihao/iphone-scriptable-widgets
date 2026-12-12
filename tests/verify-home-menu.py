"""Check the actual routes, without invoking a single device action."""
import plistlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools'))
from make_home_menu import home_workflow

def verify(wf):
    assert wf["WFWorkflowHasShortcutInputVariables"]
    assert wf["WFWorkflowInputContentItemClasses"] == ["WFStringContentItem"]
    a = [(row['WFWorkflowActionIdentifier'].removeprefix('is.workflow.actions.'),
          row['WFWorkflowActionParameters']) for row in wf['WFWorkflowActions']]
    assert a[0] == ('returntohomescreen', {})
    assert a[1][0] == 'gettext'
    assert list(a[1][1]['WFTextActionText']['Value']['attachmentsByRange'].values()) == [{'Type':'ExtensionInput'}]
    assert a[2][1]['WFCondition'] == 101
    assert a[3][1]['WFMenuItems'] == ['Будильник','Таймер','VPN','Домой']
    expected = dict(alarm='QA Alarm',timer='QA Timer',vpn='QA VPN',home='QA Home')
    assert [a[k][1]['WFTextActionText']['Value']['string'] for k in (5,7,9,11)] == list(expected)
    routes = {}
    i = 16
    while i < len(a)-1:
        first, blank, run, exit_action, last = a[i:i+5]
        assert [x[0] for x in a[i:i+5]] == ['conditional','nothing','runworkflow','exit','conditional']
        assert first[1]['GroupingIdentifier'] == last[1]['GroupingIdentifier']
        assert first[1]['WFCondition'] == 4
        assert first[1]['WFInput']['Variable']['Value']['OutputUUID'] == a[15][1]['UUID']
        assert set(run[1]) == {'UUID','WFWorkflow'}
        routes[first[1]['WFConditionalActionString']] = run[1]['WFWorkflow']['workflowName']
        i += 5
    assert routes == expected and i == 36 and a[i][0] == 'showresult'
    assert sum(op=='runworkflow' for op,_ in a)==4
    print('Home Screen, manual chooser, four fixed destinations, unknown input stops safely')

verify(home_workflow())
for path in sys.argv[1:]:
    verify(plistlib.loads(Path(path).read_bytes()))
