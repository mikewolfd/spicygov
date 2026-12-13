"""Curated facts for exact dashboard rows. Joins must conserve the source key set."""
from typing import NamedTuple


class Facts(NamedTuple):
    source: str
    joins: str
    fields: dict[str, str]


def summaries():
    for family in ("house_mailing_summary", "house_financial_summary", "house_allowance_summary",
                   "house_allowance_formula", "senate_financial_summary"):
        # Use the reported unit and status even when an amount is blank.
        amount = """replace(v.value_name,'_',' ') || ' · ' ||
          CASE WHEN v.value_status='parsed' THEN regexp_replace(regexp_replace(
             v.value_decimal::varchar,'(\\.[0-9]*?)0+$','\\1'),'\\.$','')
          ELSE replace(v.value_status,'_',' ') END || ' ' || replace(v.value_unit,'_',' ')"""
        shared = {
            "Office": "s.organization", "Appropriation": "s.appropriation_title",
            "Statement line": "s.label",
            "Report period": "p.report_period_start || ' to ' || p.report_period_end",
            "Summary period": """CASE WHEN (s.summary_period_start,s.summary_period_end)
                IS DISTINCT FROM (p.report_period_start,p.report_period_end) THEN
                s.summary_period_start || ' to ' || s.summary_period_end END""",
            "Funding period": "s.funding_period_literal",
            "Amendment": "CASE WHEN s.amended THEN 'Amended' END",
            "Source": """concat_ws(' · ', 'PDF page ' || p.source_page,
                          'printed page ' || p.printed_page)""",
            "Reading notes": "replace(array_to_string(list_sort(list_distinct(list_concat(s.issue_codes,p.issue_codes))),', '),'_',' ')",
        }
        if family == "house_allowance_formula":
            shared.update({"Target year": "s.formula_target_year", "Basis year": "s.formula_basis_year",
                            "Reference year": "s.formula_reference_year", "As reported": "s.source_expression"})
        if family == "house_allowance_summary":
            shared.update({"Allowance": "s.allowance_title", "State and district":
                           "concat_ws(' · ',s.state_literal,s.district_literal)"})
        page = f"JOIN {family}_pages p USING(source_sha256,source_page,reading_sha256)"
        row = f"{family}_rows"
        val = f"{family}_values"
        yield Facts(row, f"""{row} s {page}
            LEFT JOIN (SELECT source_sha256,source_page,summary_row_index,reading_sha256,
              string_agg({amount}, ' / ' ORDER BY value_index, value_name) AS amounts
              FROM {val} v GROUP BY ALL) a USING(source_sha256,source_page,summary_row_index,reading_sha256)""",
            {**shared, "Reported values": "a.amounts"})
        yield Facts(val, f"""{val} v JOIN {row} s
              USING(source_sha256,source_page,summary_row_index,reading_sha256) {page}""",
            {**shared, "Reported value": amount, "As printed": "v.raw_value"})


def judicial():
    judge = "concat_ws(' ',j.first_name,nullif(j.middle_name_raw,''),j.last_name,nullif(j.suffix_raw,''))"
    snapshot = "JOIN fjc_snapshots p USING(snapshot_id)"
    observed = "left(p.observed_at::varchar,10)"
    yield Facts("fjc_judges", f"fjc_judges j {snapshot}", {"Judge": judge, "Biography observed": observed})
    for source in ("fjc_appointments", "fjc_service_terms"):
        yield Facts(source, f"""fjc_appointments a JOIN fjc_service_terms t
            USING(snapshot_id,nid,service_ordinal,appointment_id,court_label_id)
            JOIN fjc_judges j USING(snapshot_id,nid)
            JOIN fjc_courts c USING(snapshot_id,court_label_id) {snapshot}""", {
                "Judge": judge, "Court": "c.court_name_raw", "Court type": "c.court_type_raw",
                "Appointing president": "a.appointing_president_raw", "Nominated": "a.nomination_date",
                "Confirmed": "a.confirmation_date", "Senate vote": "a.ayes_nays_raw",
                "Commissioned": "a.commission_date", "Senior status": "t.senior_status_date",
                "Service ended": "t.termination_date", "Reason": "t.termination_reason_raw",
                "Biography observed": observed,
            })


def comparisons():
    # A publisher's mark is not a vote. Never use Bioguide ID alone or a cosponsorship
    # identifier to recover a position. The comparison status comes from the source.
    return Facts("scorecard_action_comparisons", """
        scorecard_action_comparisons c JOIN scorecard_member_item_results r
          USING(scorecard_id,item_id,publisher_member_key,result_id,capture_id)
        JOIN scorecards s USING(scorecard_id,snapshot_id)
        JOIN scorecard_items i USING(scorecard_id,item_id,snapshot_id)
        JOIN scorecard_members m USING(scorecard_id,publisher_member_key,snapshot_id)
        LEFT JOIN member_votes v ON c.vote_id=v.vote_id AND c.official_member_key=v.member_key
        LEFT JOIN roll_call_votes q ON v.vote_id=q.vote_id
        WHERE c.source_snapshot_id=r.snapshot_id AND c.metric_id IS NOT DISTINCT FROM r.metric_id
          AND c.publisher_action_text IS NOT DISTINCT FROM r.action_text
          AND c.publisher_credit_text IS NOT DISTINCT FROM r.result_text
          AND c.publisher_eligibility_text IS NOT DISTINCT FROM r.eligibility_text
          AND (c.vote_id IS NULL OR c.official_member_key IS NULL OR
            (v.vote_id IS NOT NULL AND q.vote_id IS NOT NULL AND trim(c.vote_id)<>'' AND trim(c.official_member_key)<>''
              AND trim(c.bioguide_id)<>'' AND c.bioguide_id=v.bioguide_id
              AND c.official_position_text=v.position))""", {
        "Scorecard": "concat_ws(' · ',s.publisher_name_text,s.title)",
        "Member": "m.member_name", "Item": "i.title", "Publisher position": "c.publisher_target_text",
        "Publisher action": "r.action_text", "Publisher credit": "r.result_text",
        "Publisher eligibility": "r.eligibility_text",
        "Counts toward score": "CASE r.counts_toward_metric WHEN true THEN 'Yes' WHEN false THEN 'No' END",
        "Motion": "q.question", "Subject": "coalesce(q.vote_title,q.vote_desc,q.vote_question_text)",
        "Official vote": "v.position || ' · ' || q.vote_date",
        "Cosponsorship": """CASE WHEN c.reason='dated_official_cosponsorship_at_source_cutoff'
           THEN replace(c.official_position_normalized,'_',' ') END""",
        "Comparison": "replace(c.comparison_status,'_',' ')",
        "Reason": "replace(c.reason,'_',' ')",
    })


def rules():
    yield Facts("cbo_projection_errors", """cbo_projection_errors e JOIN cbo_eval_baselines b
        USING(component,category,subcategory,baseline_date,projected_fiscal_year,source_commit)
        JOIN cbo_eval_actuals a USING(component,category,subcategory,source_commit)
        WHERE e.projected_fiscal_year=a.fiscal_year
          AND e.projected_value_billions IS NOT DISTINCT FROM b.projected_value_billions
          AND e.actual_value_billions IS NOT DISTINCT FROM a.actual_value_billions""", {
        "Budget item": "concat_ws(' · ',e.component,e.category,nullif(e.subcategory,e.category))",
        "Baseline date": "b.baseline_date", "Fiscal year": "a.fiscal_year",
        "Original forecast": "b.projected_value_billions || ' billion USD'",
        "Adjusted forecast": "e.adjusted_projection_billions || ' billion USD'",
        "Actual": "a.actual_value_billions || ' billion USD'",
        "Forecast error": "e.projection_error_billions || ' billion USD'",
        "Error as share of actual": "e.projection_error_pct_actual || '%'",
        "Exclusion": "CASE WHEN a.excluded_from_error_analysis THEN 'Excluded from error analysis' END",
    })
    yield from judicial()
    yield Facts("bill_vote_references", """bill_vote_references b JOIN roll_call_votes v
        USING(congress,chamber,session,roll_number)""", {
        "Roll call": "concat_ws(' · ',v.vote_id,v.vote_date)", "Question": "v.question",
        "Subject": "coalesce(v.vote_title,v.vote_desc,v.vote_question_text)", "Result": "v.result",
        "Tally": """concat_ws(' · ',v.yea || ' yea',v.nay || ' nay',v.present || ' present',
                    v.not_voting || ' not voting')""",
        "Bill reference": """CASE WHEN v.conflict_count>0 OR v.bill_id IS DISTINCT FROM b.bill_id
             THEN 'Sources disagree on the bill for this roll call.' END""",
    })
    yield Facts("usaspending_transactions", """usaspending_transactions t JOIN usaspending_awards a
        USING(archive_sha256,award_key,fiscal_year)""", {
        "Recipient": "t.recipient_name", "Transaction date": "t.action_date",
        "Transaction obligation": "t.federal_action_obligation || ' USD'",
        "Selected fiscal year": "a.fiscal_year",
        "Selected obligations for this award": "a.selected_fy_obligations || ' USD'",
        "Overall award obligations": "a.publisher_overall_award_obligated_amount || ' USD'",
        "Overall award outlays": "a.publisher_overall_award_outlayed_amount || ' USD'",
    })
    yield Facts("ofac_entity_observations", """ofac_entity_observations e JOIN ofac_snapshots s
        USING(snapshot_id,selected_list)""", {
        "Primary names on list": "array_to_string(e.primary_names_json::JSON::VARCHAR[], ' · ')",
        "List": "upper(s.selected_list)", "Entity type": "e.entity_type_raw", "Data as of": "s.data_as_of_raw",
    })
    yield Facts("foreign_assistance_observations", """foreign_assistance_observations o
        JOIN foreign_assistance_snapshots s USING(snapshot_id,source_release_digest)""", {
        "Recipient": "concat_ws(' · ',o.recipient_name,o.recipient_scope)",
        "Fiscal period": "o.fiscal_period", "Measure": "o.measure",
        "Amount": "concat_ws(' ',o.amount_raw,o.unit)", "Amount status": "o.amount_status",
        "Dollar basis": """CASE WHEN o.dollar_basis='constant' THEN
            'Constant dollars · ' || coalesce(o.constant_dollar_base_year::varchar,'base year unspecified')
            ELSE o.dollar_basis END""",
        "Publisher release date": "s.publisher_release_date", "Observed": "left(s.observed_at::varchar,10)",
        "Reporting": "replace(o.reporting_status,'_',' ')",
    })
    yield Facts("fec_election_results", """fec_election_results e JOIN fec_election_workbook_rows w
        USING(source_sha256,source_sheet,source_row,source_cycle)
        LEFT JOIN fec_candidate_history h ON e.candidate_id_status='source_id' AND trim(e.candidate_id)<>''
            AND e.candidate_id=h.candidate_id AND e.source_cycle=h.cycle""", {
        "Election": "concat_ws(' · ',e.source_cycle,e.office,e.state,e.district)",
        "Entry type": "replace(e.row_kind,'_',' ')", "Ballot entry": "concat_ws(' · ',e.candidate_name,e.party)",
        "Stage and round": "concat_ws(' · ',e.stage,e.round)", "Vote basis": "replace(e.vote_basis,'_',' ')",
        "Votes": "concat_ws(' · ',e.votes_raw,e.votes_status)",
        "Primary winner mark": "CASE WHEN e.primary_winner_raw='W' THEN 'Winner (W)' ELSE e.primary_winner_raw END",
        "General winner mark": "CASE WHEN e.general_winner_raw='W' THEN 'Winner (W)' ELSE e.general_winner_raw END",
        "Election notes": "e.footnotes",
        "FEC candidate record for this cycle": "concat_ws(' · ',h.name,h.office_state,h.office_district)",
        "Candidate record election year": "h.election_year",
        "Worksheet": "concat_ws(' · ',w.source_sheet,'row ' || w.source_row,'column ' || e.source_column)",
    })
    yield from summaries()
    yield comparisons()
