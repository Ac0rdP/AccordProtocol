#!/usr/bin/env python3
"""Export an accounting journal from an Accord treasury report CSV."""

import argparse
import csv
import re
from pathlib import Path
from typing import Iterable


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
MAPPING_HEADER = ["network", "contract_id", "category", "expense_code"]
JOURNAL_HEADER = [
    "network",
    "contract_id",
    "asset",
    "category",
    "expense_code",
    "amount",
    "transaction_count",
    "proposal_ids",
]
UNMAPPED_HEADER = [
    "network",
    "contract_id",
    "asset",
    "category",
    "amount",
    "transaction_count",
    "proposal_ids",
]


def parse_amount(value: str, label: str) -> tuple[int, int]:
    match = re.fullmatch(r"(\d+)(?:\.(\d+))?", value)
    if not match:
        raise ValueError(f"{label} must be a non-negative decimal amount")
    fraction = match.group(2) or ""
    return int(f"{match.group(1)}{fraction}"), len(fraction)


def format_amount(units: int, scale: int) -> str:
    digits = str(units).rjust(scale + 1, "0")
    if scale == 0:
        return digits
    whole = digits[:-scale]
    fraction = digits[-scale:].rstrip("0")
    return f"{whole}.{fraction}" if fraction else whole


def read_mappings(path: Path) -> dict[tuple[str, str, str], str]:
    mappings: dict[tuple[str, str, str], str] = {}
    with path.open(newline="", encoding="utf-8-sig") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != MAPPING_HEADER:
            raise ValueError(f"mapping CSV header must be: {','.join(MAPPING_HEADER)}")
        for line_number, row in enumerate(reader, start=2):
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"mapping row {line_number} has the wrong number of columns")
            key = tuple((row[field] or "").strip() for field in MAPPING_HEADER[:3])
            expense_code = (row["expense_code"] or "").strip()
            if not all(key) or not expense_code:
                raise ValueError(f"mapping row {line_number} has an empty field")
            if key in mappings:
                raise ValueError(f"duplicate mapping for {key[0]}/{key[1]}/{key[2]}")
            mappings[key] = expense_code
    return mappings


def read_report(path: Path) -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []
    with path.open(newline="", encoding="utf-8-sig") as source:
        reader = csv.reader(source)
        transactions_started = False
        for values in reader:
            if values == REPORT_HEADER:
                transactions_started = True
                continue
            if not transactions_started:
                continue
            if not values:
                break
            if len(values) != len(REPORT_HEADER):
                break
            rows.append(dict(zip(REPORT_HEADER, values)))
        if not transactions_started:
            raise ValueError(f"report CSV must include the transaction header: {','.join(REPORT_HEADER)}")
    return rows


def build_records(
    transactions: Iterable[dict[str, str]],
    mappings: dict[tuple[str, str, str], str],
) -> tuple[list[list[str]], list[list[str]]]:
    totals: dict[tuple[str, str, str, str], tuple[int, int, int, list[str]]] = {}
    for row in transactions:
        network = row["network"].strip()
        contract_id = row["contract_id"].strip()
        category = row["category"].strip()
        asset = row["token"].strip()
        if not network or not contract_id or not category or not asset:
            raise ValueError("transaction row is missing treasury, category, or asset")
        units, scale = parse_amount(row["amount"], f"amount for proposal {row['proposal_id']}")
        key = (network, contract_id, asset, category)
        previous_units, previous_scale, count, proposal_ids = totals.get(key, (0, 0, 0, []))
        target_scale = max(previous_scale, scale)
        combined = (
            previous_units * 10 ** (target_scale - previous_scale)
            + units * 10 ** (target_scale - scale)
        )
        totals[key] = (combined, target_scale, count + 1, [*proposal_ids, row["proposal_id"]])

    journal: list[list[str]] = []
    unmapped: list[list[str]] = []
    for (network, contract_id, asset, category), (units, scale, count, proposal_ids) in sorted(totals.items()):
        amount = format_amount(units, scale)
        references = ";".join(proposal_ids)
        expense_code = mappings.get((network, contract_id, category))
        if expense_code is None:
            unmapped.append([network, contract_id, asset, category, amount, str(count), references])
        else:
            journal.append(
                [network, contract_id, asset, category, expense_code, amount, str(count), references]
            )
    return journal, unmapped


def safe_cell(value: str) -> str:
    return f"'{value}" if value.startswith(("=", "+", "-", "@")) else value


def write_csv(path: Path, header: list[str], rows: list[list[str]]) -> None:
    with path.open("w", newline="", encoding="utf-8") as destination:
        writer = csv.writer(destination, lineterminator="\n")
        writer.writerow(header)
        writer.writerows([[safe_cell(value) for value in row] for row in rows])


def export_journal(report_path: Path, mapping_path: Path, output_path: Path, unmapped_path: Path) -> None:
    mappings = read_mappings(mapping_path)
    transactions = read_report(report_path)
    journal, unmapped = build_records(transactions, mappings)
    write_csv(output_path, JOURNAL_HEADER, journal)
    write_csv(unmapped_path, UNMAPPED_HEADER, unmapped)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path, help="Treasury report CSV")
    parser.add_argument("--mapping", required=True, type=Path, help="Category-to-expense-code CSV")
    parser.add_argument("--output", required=True, type=Path, help="Output journal CSV")
    parser.add_argument("--unmapped-output", required=True, type=Path, help="Unmapped-category CSV")
    args = parser.parse_args(argv)
    try:
        export_journal(args.report, args.mapping, args.output, args.unmapped_output)
    except (OSError, ValueError, csv.Error) as error:
        parser.error(str(error))
    print(f"Wrote journal to {args.output} and unmapped categories to {args.unmapped_output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
