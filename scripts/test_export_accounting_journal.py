import csv
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from export_accounting_journal import export_journal


REPORT_HEADER = [
    "network",
    "contract_id",
    "proposal_id",
    "executed_at",
    "created_at",
    "category",
    "kind",
    "recipient",
    "token",
    "amount",
    "proposer",
]


class ExportAccountingJournalTests(unittest.TestCase):
    def test_exact_totals_keep_source_identity_and_list_unmapped_categories(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            report_path = directory / "report.csv"
            mapping_path = directory / "mapping.csv"
            output_path = directory / "journal.csv"
            unmapped_path = directory / "unmapped.csv"

            with report_path.open("w", newline="", encoding="utf-8") as report:
                writer = csv.writer(report)
                writer.writerow(REPORT_HEADER)
                writer.writerow(
                    ["testnet", "CTR-001", "1", "2026-01-01", "2026-01-01", "Payroll", "transfer", "G1", "USDC", "0.1", "G2"]
                )
                writer.writerow(
                    ["testnet", "CTR-001", "2", "2026-01-02", "2026-01-01", "Payroll", "transfer", "G1", "USDC", "0.2", "G2"]
                )
                writer.writerow(
                    ["testnet", "CTR-001", "3", "2026-01-03", "2026-01-01", "Travel", "transfer", "G1", "XLM", "1.25", "G2"]
                )
                writer.writerow(["section", "token", "category", "total", "count"])

            with mapping_path.open("w", newline="", encoding="utf-8") as mapping:
                writer = csv.writer(mapping)
                writer.writerow(["network", "contract_id", "category", "expense_code"])
                writer.writerow(["testnet", "CTR-001", "Payroll", "0012"])

            export_journal(report_path, mapping_path, output_path, unmapped_path)

            with output_path.open(newline="", encoding="utf-8") as journal:
                rows = list(csv.reader(journal))
            self.assertEqual(
                rows[1],
                ["testnet", "CTR-001", "USDC", "Payroll", "0012", "0.3", "2", "1;2"],
            )

            with unmapped_path.open(newline="", encoding="utf-8") as unmapped:
                rows = list(csv.reader(unmapped))
            self.assertEqual(rows[1], ["testnet", "CTR-001", "XLM", "Travel", "1.25", "1", "3"])

    def test_duplicate_treasury_category_mappings_are_rejected(self):
        with tempfile.TemporaryDirectory() as temporary_directory:
            directory = Path(temporary_directory)
            report_path = directory / "report.csv"
            mapping_path = directory / "mapping.csv"
            output_path = directory / "journal.csv"
            unmapped_path = directory / "unmapped.csv"

            with report_path.open("w", newline="", encoding="utf-8") as report:
                csv.writer(report).writerow(REPORT_HEADER)
            with mapping_path.open("w", newline="", encoding="utf-8") as mapping:
                writer = csv.writer(mapping)
                writer.writerow(["network", "contract_id", "category", "expense_code"])
                writer.writerow(["testnet", "CTR-001", "Payroll", "0012"])
                writer.writerow(["testnet", "CTR-001", "Payroll", "0042"])

            with self.assertRaisesRegex(ValueError, "duplicate mapping"):
                export_journal(report_path, mapping_path, output_path, unmapped_path)


if __name__ == "__main__":
    unittest.main()
