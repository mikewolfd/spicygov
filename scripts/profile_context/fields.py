"""Supply readable same-record fields omitted from the compact exact indexes."""
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
Facts = runpy.run_path(str(HERE / 'facts.py'))['Facts']


def additional_fields():
    policy = json.loads((HERE.parents[1] / 'lib/dashboard-fields.json').read_bytes())
    for table, names in policy.items():
        # Keep decimal amounts as text. Browser formatting uses each source's
        # status, basis and units. Field names here never become display labels.
        expressions = {field: f'x."{field}"' for field in names}
        if table == 'federal_register_documents':
            # Never present a truncated action as the full statement.
            expressions['action'] = "CASE WHEN strlen(x.action)<=4096 THEN x.action END"
        yield Facts(table, f'{table} x', expressions)


def linked_fields():
    yield Facts('bill_committee_activities', """bill_committee_activities x
      LEFT JOIN congress_bills b USING(bill_id)
      LEFT JOIN committees c USING(system_code)""", {
        'Activity': 'x.activity_name', 'Date': 'x.activity_date', 'Bill': 'b.title',
        'Committee': 'c.name', 'Chamber': 'c.chamber',
    })
    yield Facts('docket_attributes', 'docket_attributes x LEFT JOIN dockets d USING(docket_id)', {
        'Docket': 'coalesce(d.title,x.short_title,x.docket_id)', 'Agency': 'd.agency_code',
        'Type': 'd.docket_type', 'Organization': 'x.organization', 'Program': 'x.program',
        'Effective date': 'x.effective_date', 'Regulation identifier': 'd.rin',
    })
    yield Facts('scorecard_metric_components', """scorecard_metric_components x
      JOIN scorecard_metrics m ON x.scorecard_id=m.scorecard_id AND x.snapshot_id=m.snapshot_id
        AND m.metric_id=x.parent_metric_id
      JOIN scorecard_metrics c ON x.scorecard_id=c.scorecard_id AND x.snapshot_id=c.snapshot_id
        AND c.metric_id=x.component_metric_id""", {
        'Score': 'm.name', 'Component': 'c.name', 'Weight': 'coalesce(x.weight_text,x.weight_number::varchar)',
        'Calculation': 'x.combination_rule_text', 'Unit': 'c.value_unit_text',
    })
    yield Facts('scorecard_publishers', """scorecard_publishers x LEFT JOIN
        (SELECT publisher_id,count(*) AS editions FROM scorecards GROUP BY publisher_id) s USING(publisher_id)""", {
        'Publisher': 'x.name', 'Abbreviation': 'x.abbreviation',
        'Scorecards in this collection': 'coalesce(s.editions,0)',
    })
