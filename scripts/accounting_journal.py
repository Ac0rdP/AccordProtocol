#!/usr/bin/env python3
"""Build balanced accounting postings and a trial balance from a treasury report."""

import argparse
import csv
import json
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
CHART_HEADER = ["account_code", "account_name", "account_type"]
CATEGORY_MAPPING_HEADER = ["network", "contract_id", "category", "expense_code"]
TREASURY_MAPPING_HEADER = ["network", "contract_id", "asset", "asset_code"]
JOURNAL_HEADER = [
    "network",
    "contract_id",
    "proposal_id",
    "source_id",
    "asset",
    "category",
    "account_code",
    "account_name",
    "account_type",
    "debit",
    "credit",
]
UNMAPPED_HEADER = [
    "network",
    "contract_id",
    "proposal_id",
    "source_id",
    "asset",
    "category",
    "amount",
    "reason",
]
TRIAL_BALANCE_HEADER = [
    "network",
    "contract_id",
    "account_code",
    "account_name",
    "account_type",
    "asset",
    "debits",
    "credits",
    "difference",
    "balanced",
]
ACCOUNT_TYPES = {"asset", "liability", "equity", "revenue", "expense"}
DECIMAL_PATTERN = re.compile(r"(\d+)(?:\.(\d+))?")
ACCOUNT_CODE_PATTERN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


def parse_amount(value: str, label: str) -> tuple[int, int]:
    match = DECIMAL_PATTERN.fullmatch(value.strip())
    if not match:
        raise ValueError(f"{label} must be a non-negative decimal amount")
    fraction = match.group(2) or ""
    return int(f"{match.group(1)}{fraction}"), len(fraction)


def add_amount(
    left: tuple[int, int], right: tuple[int, int]
) -> tuple[int, int]:
    scale = max(left[1], right[1])
    return (
        left[0] * 10 ** (scale - left[1])
        + right[0] * 10 ** (scale - right[1]),
        scale,
    )


def format_amount(units: int, scale: int) -> str:
    digits = str(abs(units)).rjust(scale + 1, "0")
    if scale:
        whole = digits[:-scale]
        fraction = digits[-scale:].rstrip("0")
        formatted = f"{whole}.{fraction}" if fraction else whole
    else:
        formatted = digits
    return f"-{formatted}" if units < 0 else formatted


def read_csv_rows(path: Path, header: list[str]) -> list[dict[str, str]]:
    with path.open(newline="", encoding="utf-8-sig") as source:
        reader = csv.DictReader(source)
        if reader.fieldnames != header:
            raise ValueError(f"{path} header must be: {','.join(header)}")
        rows = []
        for line_number, row in enumerate(reader, start=2):
            if None in row or any(value is None for value in row.values()):
                raise ValueError(f"{path} row {line_number} has the wrong number of columns")
            rows.append({key: (value or "").strip() for key, value in row.items()})
        return rows


def read_chart_of_accounts(path: Path) -> dict[str, dict[str, str]]:
    accounts: dict[str, dict[str, str]] = {}
    for line_number, row in enumerate(read_csv_rows(path, CHART_HEADER), start=2):
        code = row["account_code"]
        name = row["account_name"]
        account_type = row["account_type"].lower()
        if not ACCOUNT_CODE_PATTERN.fullmatch(code):
            raise ValueError(f"chart row {line_number} has an invalid account code")
        if not name or not account_type:
            raise ValueError(f"chart row {line_number} has an empty name or type")
        if account_type not in ACCOUNT_TYPES:
            raise ValueError(
                f"chart row {line_number} has unsupported account type {account_type!r}"
            )
        if code in accounts:
            raise ValueError(f"duplicate account code {code!r}")
        accounts[code] = {
            "account_code": code,
            "account_name": name,
            "account_type": account_type,
        }
    return accounts


def read_mappings(
    path: Path, header: list[str], key_fields: list[str], value_field: str
) -> dict[tuple[str, ...], str]:
    mappings: dict[tuple[str, ...], str] = {}
    for line_number, row in enumerate(read_csv_rows(path, header), start=2):
        key = tuple(row[field] for field in key_fields)
        value = row[value_field]
        if not all(key) or not value:
            raise ValueError(f"mapping row {line_number} has an empty field")
        if key in mappings:
            raise ValueError(f"duplicate mapping for {'/'.join(key)}")
        mappings[key] = value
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
                raise ValueError("treasury report contains a malformed transaction row")
            rows.append(dict(zip(REPORT_HEADER, values)))
        if not transactions_started:
            raise ValueError(
                f"report CSV must include the transaction header: {','.join(REPORT_HEADER)}"
            )
    return rows


def source_id(network: str, contract_id: str, proposal_id: str) -> str:
    return json.dumps([network, contract_id, proposal_id], separators=(",", ":"))


def validate_mappings(
    category_mappings: dict[tuple[str, ...], str],
    treasury_mappings: dict[tuple[str, ...], str],
    accounts: dict[str, dict[str, str]],
) -> None:
    for code in category_mappings.values():
        account = accounts.get(code)
        if account is None:
            raise ValueError(f"expense account {code!r} is not in the chart")
        if account["account_type"] != "expense":
            raise ValueError(f"mapped expense account {code!r} is not an expense")
    for code in treasury_mappings.values():
        account = accounts.get(code)
        if account is None:
            raise ValueError(f"treasury account {code!r} is not in the chart")
        if account["account_type"] != "asset":
            raise ValueError(f"treasury account {code!r} is not an asset")


def build_journal(
    transactions: Iterable[dict[str, str]],
    category_mappings: dict[tuple[str, ...], str],
    treasury_mappings: dict[tuple[str, ...], str],
    accounts: dict[str, dict[str, str]],
) -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    journal: list[dict[str, str]] = []
    unmapped: list[dict[str, str]] = []
    seen_sources: set[tuple[str, str, str]] = set()
    validate_mappings(category_mappings, treasury_mappings, accounts)

    for row in transactions:
        network = row["network"].strip()
        contract_id = row["contract_id"].strip()
        proposal_id = row["proposal_id"].strip()
        category = row["category"].strip()
        asset = row["token"].strip()
        amount_text = row["amount"].strip()
        if not all((network, contract_id, proposal_id, category, asset)):
            raise ValueError("transaction row is missing treasury, proposal, category, or asset")
        if row["kind"].strip().lower() != "transfer":
            raise ValueError(f"proposal {proposal_id} is not a transfer")
        if not row["executed_at"].strip():
            raise ValueError(f"proposal {proposal_id} has no execution timestamp")
        if not re.fullmatch(r"[0-9]+", proposal_id):
            raise ValueError(f"proposal ID {proposal_id!r} must be a non-negative integer")

        identity = (network, contract_id, proposal_id)
        if identity in seen_sources:
            raise ValueError(f"duplicate journal source {source_id(*identity)}")
        seen_sources.add(identity)

        units, scale = parse_amount(amount_text, f"amount for proposal {proposal_id}")
        amount = format_amount(units, scale)
        reference = source_id(*identity)
        expense_code = category_mappings.get((network, contract_id, category))
        treasury_code = treasury_mappings.get((network, contract_id, asset))

        missing_mappings = []
        if expense_code is None:
            missing_mappings.append("no expense account mapping")
        if treasury_code is None:
            missing_mappings.append("no treasury asset account mapping")

        if not missing_mappings:
            expense = accounts.get(expense_code)
            treasury = accounts.get(treasury_code)
            if expense is None or treasury is None:
                raise ValueError("mapped account is missing from the chart")

        if missing_mappings:
            unmapped.append(
                {
                    "network": network,
                    "contract_id": contract_id,
                    "proposal_id": proposal_id,
                    "source_id": reference,
                    "asset": asset,
                    "category": category,
                    "amount": amount,
                    "reason": "; ".join(missing_mappings),
                }
            )
            continue

        for account, debit, credit in (
            (expense, amount, "0"),
            (treasury, "0", amount),
        ):
            journal.append(
                {
                    "network": network,
                    "contract_id": contract_id,
                    "proposal_id": proposal_id,
                    "source_id": reference,
                    "asset": asset,
                    "category": category,
                    **account,
                    "debit": debit,
                    "credit": credit,
                }
            )

    validate_journal_balance(journal)
    return journal, unmapped


def validate_journal_balance(journal: Iterable[dict[str, str]]) -> None:
    totals: dict[tuple[str, str, str], tuple[tuple[int, int], tuple[int, int]]] = {}
    for posting in journal:
        key = (posting["network"], posting["contract_id"], posting["asset"])
        debit = parse_amount(posting["debit"], "journal debit")
        credit = parse_amount(posting["credit"], "journal credit")
        previous_debit, previous_credit = totals.get(key, ((0, 0), (0, 0)))
        totals[key] = (
            add_amount(previous_debit, debit),
            add_amount(previous_credit, credit),
        )
    for key, (debits, credits) in totals.items():
        scale = max(debits[1], credits[1])
        if debits[0] * 10 ** (scale - debits[1]) != credits[0] * 10 ** (
            scale - credits[1]
        ):
            raise ValueError(f"journal is unbalanced for {key[0]}/{key[1]}/{key[2]}")


def build_trial_balance(
    journal: Iterable[dict[str, str]],
) -> list[dict[str, str]]:
    totals: dict[
        tuple[str, str, str, str],
        tuple[dict[str, str], tuple[int, int], tuple[int, int]],
    ] = {}
    for posting in journal:
        key = (
            posting["network"],
            posting["contract_id"],
            posting["account_code"],
            posting["asset"],
        )
        account = {
            "account_code": posting["account_code"],
            "account_name": posting["account_name"],
            "account_type": posting["account_type"],
        }
        previous = totals.get(key, (account, (0, 0), (0, 0)))
        debit = add_amount(previous[1], parse_amount(posting["debit"], "journal debit"))
        credit = add_amount(previous[2], parse_amount(posting["credit"], "journal credit"))
        totals[key] = (account, debit, credit)

    result = []
    for (network, contract_id, _, asset), (account, debit, credit) in sorted(totals.items()):
        scale = max(debit[1], credit[1])
        difference = (
            debit[0] * 10 ** (scale - debit[1])
            - credit[0] * 10 ** (scale - credit[1]),
            scale,
        )
        result.append(
            {
                "network": network,
                "contract_id": contract_id,
                **account,
                "asset": asset,
                "debits": format_amount(*debit),
                "credits": format_amount(*credit),
                "difference": format_amount(*difference),
                "balanced": "true" if difference[0] == 0 else "false",
            }
        )
    return result


def safe_cell(value: str) -> str:
    return f"'{value}" if value.startswith(("=", "+", "-", "@")) else value


def write_csv(
    path: Path, header: list[str], rows: Iterable[dict[str, str]]
) -> None:
    with path.open("w", newline="", encoding="utf-8") as destination:
        writer = csv.DictWriter(destination, fieldnames=header, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            safe_row = {
                key: value
                if key in {"debit", "credit", "amount", "debits", "credits", "difference"}
                else safe_cell(value)
                for key, value in row.items()
            }
            writer.writerow(safe_row)


def export_journal(
    report_path: Path,
    chart_path: Path,
    category_mapping_path: Path,
    treasury_mapping_path: Path,
    journal_path: Path,
    unmapped_path: Path,
    trial_balance_path: Path,
) -> None:
    accounts = read_chart_of_accounts(chart_path)
    category_mappings = read_mappings(
        category_mapping_path,
        CATEGORY_MAPPING_HEADER,
        ["network", "contract_id", "category"],
        "expense_code",
    )
    treasury_mappings = read_mappings(
        treasury_mapping_path,
        TREASURY_MAPPING_HEADER,
        ["network", "contract_id", "asset"],
        "asset_code",
    )
    transactions = read_report(report_path)
    journal, unmapped = build_journal(
        transactions, category_mappings, treasury_mappings, accounts
    )
    trial_balance = build_trial_balance(journal)
    write_csv(journal_path, JOURNAL_HEADER, journal)
    write_csv(unmapped_path, UNMAPPED_HEADER, unmapped)
    write_csv(trial_balance_path, TRIAL_BALANCE_HEADER, trial_balance)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--report", required=True, type=Path, help="Treasury report CSV")
    parser.add_argument("--chart", required=True, type=Path, help="Chart of accounts CSV")
    parser.add_argument(
        "--category-mapping",
        required=True,
        type=Path,
        help="Treasury/category expense mapping CSV",
    )
    parser.add_argument(
        "--treasury-mapping", required=True, type=Path, help="Treasury/asset account mapping CSV"
    )
    parser.add_argument("--journal", required=True, type=Path, help="Output journal CSV")
    parser.add_argument(
        "--unmapped", required=True, type=Path, help="Output unmapped transfers CSV"
    )
    parser.add_argument(
        "--trial-balance", required=True, type=Path, help="Output trial balance CSV"
    )
    args = parser.parse_args(argv)
    try:
        export_journal(
            args.report,
            args.chart,
            args.category_mapping,
            args.treasury_mapping,
            args.journal,
            args.unmapped,
            args.trial_balance,
        )
    except (OSError, ValueError, csv.Error) as error:
        parser.error(str(error))
    print(
        f"Wrote journal to {args.journal}, unmapped transfers to {args.unmapped}, "
        f"and trial balance to {args.trial_balance}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
