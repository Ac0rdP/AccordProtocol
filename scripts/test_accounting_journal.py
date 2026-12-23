import csv
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from accounting_journal import (
    CHART_HEADER,
    REPORT_HEADER,
    build_journal,
    build_trial_balance,
    export_journal,
    read_chart_of_accounts,
)


def report_row(
    network: str, contract_id: str, proposal_id: str, category: str, token: str, amount: str
) -> list[str]:
    return [
        network,
        contract_id,
        proposal_id,
        "2026-01-02T00:00:00Z",
        "2026-01-01T00:00:00Z",
        category,
        "transfer",
        "GRECIPIENT",
        token,
        amount,
        "GPROPOSER",
    ]


class AccountingJournalTests(unittest.TestCase):
    def test_export_is_exact_balanced_and_keeps_distinct_treasury_sources(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            report_path = directory / "report.csv"
            chart_path = directory / "chart.csv"
            category_path = directory / "categories.csv"
            treasury_path = directory / "treasuries.csv"
            journal_path = directory / "journal.csv"
            unmapped_path = directory / "unmapped.csv"
            trial_balance_path = directory / "trial-balance.csv"

            with report_path.open("w", newline="", encoding="utf-8") as report:
                writer = csv.writer(report)
                writer.writerow(REPORT_HEADER)
                writer.writerow(report_row("testnet", "CTR-001", "7", "Payroll", "USDC", "0.1"))
                writer.writerow(report_row("testnet", "CTR-001", "8", "Payroll", "USDC", "0.20"))
                writer.writerow(report_row("mainnet", "CTR-002", "7", "Payroll", "USDC", "1.25"))
                writer.writerow([])
                writer.writerow(["section", "token", "category", "total", "count"])

            with chart_path.open("w", newline="", encoding="utf-8") as chart:
                writer = csv.writer(chart)
                writer.writerow(CHART_HEADER)
                writer.writerow(["0012", "Payroll expense", "expense"])
                writer.writerow(["1000", "USDC treasury", "asset"])

            with category_path.open("w", newline="", encoding="utf-8") as mappings:
                writer = csv.writer(mappings)
                writer.writerow(["network", "contract_id", "category", "expense_code"])
                writer.writerow(["testnet", "CTR-001", "Payroll", "0012"])
                writer.writerow(["mainnet", "CTR-002", "Payroll", "0012"])

            with treasury_path.open("w", newline="", encoding="utf-8") as mappings:
                writer = csv.writer(mappings)
                writer.writerow(["network", "contract_id", "asset", "asset_code"])
                writer.writerow(["testnet", "CTR-001", "USDC", "1000"])
                writer.writerow(["mainnet", "CTR-002", "USDC", "1000"])

            export_journal(
                report_path,
                chart_path,
                category_path,
                treasury_path,
                journal_path,
                unmapped_path,
                trial_balance_path,
            )

            with journal_path.open(newline="", encoding="utf-8") as journal_file:
                rows = list(csv.DictReader(journal_file))
            self.assertEqual(len(rows), 6)
            self.assertEqual(rows[0]["account_code"], "0012")
            self.assertEqual(rows[0]["debit"], "0.1")
            self.assertEqual(rows[1]["credit"], "0.1")
            self.assertEqual(rows[2]["debit"], "0.2")
            self.assertEqual(rows[0]["source_id"], '["testnet","CTR-001","7"]')
            self.assertEqual(rows[4]["source_id"], '["mainnet","CTR-002","7"]')
            for index in range(0, len(rows), 2):
                self.assertEqual(rows[index]["debit"], rows[index + 1]["credit"])
                self.assertEqual(rows[index]["credit"], rows[index + 1]["debit"])

            with trial_balance_path.open(newline="", encoding="utf-8") as trial_file:
                trial_rows = list(csv.DictReader(trial_file))
            self.assertEqual(len(trial_rows), 4)
            self.assertTrue(all(row["balanced"] == "true" for row in trial_rows))
            self.assertTrue(all(row["difference"] == "0" for row in trial_rows))
            with unmapped_path.open(newline="", encoding="utf-8") as unmapped_file:
                self.assertEqual(list(csv.DictReader(unmapped_file)), [])

    def test_chart_preserves_leading_zero_codes_and_rejects_duplicates(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            chart_path = Path(temporary_directory) / "chart.csv"
            with chart_path.open("w", newline="", encoding="utf-8") as chart:
                writer = csv.writer(chart)
                writer.writerow(CHART_HEADER)
                writer.writerow(["0012", "Payroll", "expense"])
            self.assertIn("0012", read_chart_of_accounts(chart_path))

            with chart_path.open("a", newline="", encoding="utf-8") as chart:
                csv.writer(chart).writerow(["0012", "Duplicate", "expense"])
            with self.assertRaisesRegex(ValueError, "duplicate account code"):
                read_chart_of_accounts(chart_path)

    def test_chart_rejects_invalid_codes_empty_names_and_unknown_types(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            chart_path = Path(temporary_directory) / "chart.csv"
            for row, message in (
                (["=1", "Payroll", "expense"], "invalid account code"),
                (["0012", "", "expense"], "empty name or type"),
                (["0012", "Payroll", "cash"], "unsupported account type"),
            ):
                with self.subTest(row=row):
                    with chart_path.open("w", newline="", encoding="utf-8") as chart:
                        writer = csv.writer(chart)
                        writer.writerow(CHART_HEADER)
                        writer.writerow(row)
                    with self.assertRaisesRegex(ValueError, message):
                        read_chart_of_accounts(chart_path)

    def test_unmapped_transfers_are_reported_without_a_guessed_account(self):
        transactions = [
            dict(zip(REPORT_HEADER, report_row("testnet", "CTR-001", "1", "Travel", "XLM", "2")))
        ]
        accounts = {
            "1000": {"account_code": "1000", "account_name": "Treasury", "account_type": "asset"}
        }
        treasury = {("testnet", "CTR-001", "XLM"): "1000"}
        journal, unmapped = build_journal(transactions, {}, treasury, accounts)
        self.assertEqual(journal, [])
        self.assertEqual(unmapped[0]["reason"], "no expense account mapping")
        self.assertEqual(unmapped[0]["source_id"], '["testnet","CTR-001","1"]')

    def test_trial_balance_exposes_unbalanced_input(self):
        posting = {
            "network": "testnet",
            "contract_id": "CTR-001",
            "proposal_id": "1",
            "source_id": '["testnet","CTR-001","1"]',
            "asset": "USDC",
            "category": "Payroll",
            "account_code": "0012",
            "account_name": "Payroll expense",
            "account_type": "expense",
            "debit": "1.25",
            "credit": "0",
        }
        rows = build_trial_balance([posting])
        self.assertEqual(rows[0]["debits"], "1.25")
        self.assertEqual(rows[0]["credits"], "0")
        self.assertEqual(rows[0]["difference"], "1.25")
        self.assertEqual(rows[0]["balanced"], "false")

    def test_duplicate_source_ids_within_a_treasury_are_rejected(self):
        row = dict(zip(REPORT_HEADER, report_row("testnet", "CTR-001", "1", "Payroll", "USDC", "1")))
        accounts = {
            "0012": {"account_code": "0012", "account_name": "Payroll", "account_type": "expense"},
            "1000": {"account_code": "1000", "account_name": "Treasury", "account_type": "asset"},
        }
        mappings = {("testnet", "CTR-001", "Payroll"): "0012"}
        treasury = {("testnet", "CTR-001", "USDC"): "1000"}
        with self.assertRaisesRegex(ValueError, "duplicate journal source"):
            build_journal([row, row], mappings, treasury, accounts)


if __name__ == "__main__":
    unittest.main()
