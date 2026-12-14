#!/usr/bin/env python3
"""Import Zhipu (BigModel) expense-bill exports into deepseek-usage's GLM usage snapshot.

The BigModel console (财务 → 费用账单 → 费用明细 → 选择月 → 导出数据, then
导出记录 → 下载) can export two kinds of xlsx files (both are saved by the
browser into the Downloads folder; copy them into the export directory, or
point --input straight at Downloads):

  * 费用明细 (按天): 智谱AI开放平台费用明细YYYY-MM_<ts>.xlsx
  * 月度账单:      智谱AI开放平台月度账单YYYY-MM-YYYY-MM_<ts>.xlsx

Rename them to detail-YYYY-MM.xlsx / monthly-YYYY-MM_YYYY-MM.xlsx or keep the
original Chinese names; this script accepts both and uses the newest file per
month. It aggregates token usage (输入 / 输出 / 缓存命中 / 不区分输入输出) and
API call counts from the per-day detail export, and keeps the monthly bill totals
as the authoritative spend figures.

Usage (DSH's bundled python has openpyxl):
  <dsh-runtime>/python/python.exe import-glm-bills.py [--input DIR] [--output FILE]
  # e.g. --input C:\Users\<you>\Downloads
Defaults:
  --input  %USERPROFILE%\\.dsh\\deepseek-usage-web\\glm-exports
  --output %USERPROFILE%\\.dsh\\deepseek-usage-web\\glm-usage.json

After importing, the plugin's 余额/Token page picks up `glm-usage.json` on the
next load (or refresh): the GLM row in the overview table, the GLM bar chart and
its per-day/per-model hover card, and the GLM section table all switch from
platform "not provided" to the exported history. Re-export the current month
whenever you want that history to stay current.
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
import sys
import time
from collections import defaultdict

try:
    from openpyxl import load_workbook
except ImportError as exc:  # pragma: no cover
    sys.exit("需要 openpyxl（DSH 自带 Python 已包含）：%s" % exc)


def norm_date(value):
    if value is None:
        return None
    text = str(value).strip()
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})", text)
    if not m:
        return None
    return "%04d-%02d-%02d" % (int(m.group(1)), int(m.group(2)), int(m.group(3)))


def num(value, default=0.0):
    if value is None or value == "":
        return default
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def read_sheet(path):
    wb = load_workbook(path, data_only=True)
    ws = wb.worksheets[0]
    rows = list(ws.iter_rows(values_only=True))
    if not rows:
        return [], {}
    header = ["" if cell is None else str(cell).strip() for cell in rows[0]]
    index = {name: i for i, name in enumerate(header)}
    return rows[1:], index


def cell(row, index, name):
    i = index.get(name)
    if i is None or i >= len(row):
        return None
    return row[i]


def choose_files(input_dir):
    detail = {}
    monthly = []
    for path in glob.glob(os.path.join(input_dir, "*.xlsx")):
        name = os.path.basename(path)
        m = re.search(r"detail-(\d{4}-\d{2})", name) or re.search(r"费用明细(\d{4}-\d{2})", name)
        if m:
            month = m.group(1)
            previous = detail.get(month)
            if previous is None or os.path.getmtime(path) > os.path.getmtime(previous):
                detail[month] = path
        if re.search(r"monthly-", name) or "月度账单" in name:
            monthly.append(path)
    monthly.sort(key=os.path.getmtime, reverse=True)
    return detail, (monthly[0] if monthly else None)


def parse_detail(path):
    """Return token rows aggregated by day/model, calls, and per-month usage cost."""
    rows, index = read_sheet(path)
    month = None
    m = re.search(r"(\d{4}-\d{2})", os.path.basename(path))
    if m:
        month = m.group(1)

    by_day = defaultdict(lambda: {"tokens": 0, "input": 0, "output": 0, "cache": 0, "other": 0, "requests": 0, "models": defaultdict(lambda: {"tokens": 0, "input": 0, "output": 0, "cache": 0, "other": 0, "requests": 0})})
    call_groups = {}
    billing_rows = 0
    detail_cost_all = 0.0
    usage_cost = 0.0
    dates = set()

    for row in rows:
        date = norm_date(cell(row, index, "账期(自然日)"))
        if date is None:
            continue
        dates.add(date)
        product_type = "" if cell(row, index, "产品类型") is None else str(cell(row, index, "产品类型"))
        unit = "" if cell(row, index, "用量单位") is None else str(cell(row, index, "用量单位")).strip().lower()
        price_type = "" if cell(row, index, "价格类型") is None else str(cell(row, index, "价格类型")).strip()
        model = "" if cell(row, index, "模型编码（推理专用）") is None else str(cell(row, index, "模型编码（推理专用）")).strip()
        api_key = "" if cell(row, index, "apiKey") is None else str(cell(row, index, "apiKey")).strip()
        product_code = "" if cell(row, index, "模型产品编码") is None else str(cell(row, index, "模型产品编码")).strip()
        usage = num(cell(row, index, "用量"))
        cost = num(cell(row, index, "总消费金额（结算金额加总）"))
        requests = cell(row, index, "请求次数 (仅API)")
        billing_rows += 1
        detail_cost_all += cost
        if unit != "token":
            # 应用组件 / Tokens包 / 调整行等：只有金额，不计入 Token 与调用。
            continue
        usage_cost += cost
        bucket = "other"
        if price_type == "输入":
            bucket = "input"
        elif price_type == "输出":
            bucket = "output"
        elif price_type == "缓存命中":
            bucket = "cache"
        elif price_type == "不区分输入输出":
            bucket = "other"
        day = by_day[date]
        model_day = day["models"][model]
        day["tokens"] += usage
        model_day["tokens"] += usage
        if bucket != "other":
            day[bucket] += usage
            model_day[bucket] += usage
        else:
            day["other"] += usage
            model_day["other"] += usage
        if requests is not None and str(requests).strip() != "":
            key = (date, api_key, model, product_type, product_code)
            req = int(round(num(requests)))
            call_groups[key] = max(call_groups.get(key, 0), req)

    # One request group is one API key/model/price tier/day; the same count is
    # repeated on the 输入/输出/缓存命中 rows, so take the max per group and sum.
    for (date, _api_key, model, _product_type, _product_code), req in call_groups.items():
        if req <= 0:
            continue
        by_day[date]["requests"] += req
        by_day[date]["models"][model]["requests"] += req

    return {
        "month": month,
        "rows": billing_rows,
        "dates": sorted(dates),
        "detail_cost_all": detail_cost_all,
        "usage_cost": usage_cost,
        "by_day": {date: value for date, value in by_day.items() if value["tokens"] > 0 or value["requests"] > 0},
    }


def parse_monthly(path):
    rows, index = read_sheet(path)
    bills = {}
    for row in rows:
        month = cell(row, index, "账期(月)")
        if month is None:
            continue
        month_text = str(month).strip()[:7]
        if not re.match(r"^\d{4}-\d{2}$", month_text):
            continue
        bills[month_text] = {
            "month": month_text,
            "totalSpend": round(num(cell(row, index, "总消费金额")), 8),
            "listPrice": round(num(cell(row, index, "目录总价")), 8),
            "voucher": round(num(cell(row, index, "赠金抵扣金额")), 8),
            "payable": round(num(cell(row, index, "应付金额")), 8),
            "paid": round(num(cell(row, index, "已付款金额")), 8),
            "status": "" if cell(row, index, "结算状态") is None else str(cell(row, index, "结算状态")),
        }
    return bills


def main():
    home = os.path.expanduser("~")
    default_input = os.path.join(home, ".dsh", "deepseek-usage-web", "glm-exports")
    default_output = os.path.join(home, ".dsh", "deepseek-usage-web", "glm-usage.json")
    parser = argparse.ArgumentParser(description="Import BigModel expense-bill xlsx exports into glm-usage.json")
    parser.add_argument("--input", default=default_input)
    parser.add_argument("--output", default=default_output)
    args = parser.parse_args()

    detail_files, monthly_file = choose_files(args.input)
    if not detail_files:
        sys.exit("未在 %s 找到费用明细 xlsx（detail-YYYY-MM.xlsx 或 智谱AI开放平台费用明细YYYY-MM_*.xlsx）" % args.input)

    monthly_bills = parse_monthly(monthly_file) if monthly_file else {}
    by_day = {}
    by_model = defaultdict(lambda: {"tokens": 0, "input": 0, "output": 0, "cache": 0, "other": 0, "requests": 0})
    month_meta = []
    warnings = []
    for month in sorted(detail_files):
        parsed = parse_detail(detail_files[month])
        detail_cost = parsed["detail_cost_all"]
        bill = monthly_bills.get(month)
        bill_cost = bill["totalSpend"] if bill is not None else detail_cost
        if bill is None:
            warnings.append("%s 没有月度账单，使用费用明细金额作为消费" % month)
        elif abs(detail_cost - bill_cost) > 0.01:
            warnings.append("%s 明细金额 %.6f 与月账单 %.6f 不一致（差 %.6f），消费以月账单为准" % (month, detail_cost, bill_cost, bill_cost - detail_cost))
        month_meta.append({
            "month": month,
            "file": os.path.basename(detail_files[month]),
            "rows": parsed["rows"],
            "firstDate": parsed["dates"][0] if parsed["dates"] else None,
            "lastDate": parsed["dates"][-1] if parsed["dates"] else None,
            "totalSpend": round(bill_cost, 8),
            "detailCost": round(detail_cost, 8),
            "usageCost": round(parsed["usage_cost"], 8),
        })
        for date, value in parsed["by_day"].items():
            day = by_day.setdefault(date, {"date": date, "tokens": 0, "input": 0, "output": 0, "cache": 0, "other": 0, "requests": 0, "models": {}})
            for field in ("tokens", "input", "output", "cache", "other", "requests"):
                day[field] += value[field]
            for model, data in value["models"].items():
                acc = by_model[model]
                acc["model"] = model
                for field in ("tokens", "input", "output", "cache", "other", "requests"):
                    acc[field] += data[field]
                day_model = day["models"].setdefault(model, {"model": model, "tokens": 0, "input": 0, "output": 0, "cache": 0, "other": 0, "requests": 0})
                for field in ("tokens", "input", "output", "cache", "other", "requests"):
                    day_model[field] += data[field]

    days = []
    for date in sorted(by_day):
        day = by_day[date]
        models = [
            {"model": m["model"], "tokens": int(round(m["tokens"])), "input": int(round(m["input"])), "output": int(round(m["output"])), "cache": int(round(m["cache"])), "other": int(round(m["other"])), "requests": m["requests"]}
            for m in sorted(day["models"].values(), key=lambda item: (-item["tokens"], -item["requests"], item["model"]))
        ]
        days.append({
            "date": date,
            "tokens": int(round(day["tokens"])),
            "input": int(round(day["input"])),
            "output": int(round(day["output"])),
            "cache": int(round(day["cache"])),
            "other": int(round(day["other"])),
            "requests": day["requests"],
            "models": models,
        })
    models = [
        {"model": m["model"], "tokens": int(round(m["tokens"])), "input": int(round(m["input"])), "output": int(round(m["output"])), "cache": int(round(m["cache"])), "other": int(round(m["other"])), "requests": m["requests"]}
        for m in sorted(by_model.values(), key=lambda item: (-item["tokens"], -item["requests"], item["model"]))
    ]
    totals = {field: sum(d[field] for d in days) for field in ("tokens", "input", "output", "cache", "other", "requests")}
    billing_months = []
    for meta in month_meta:
        bill = monthly_bills.get(meta["month"])
        billing_months.append({
            "month": meta["month"],
            "totalSpend": round(bill["totalSpend"] if bill else meta["totalSpend"], 8),
            "payable": round(bill["payable"] if bill else 0.0, 8),
            "voucher": round(bill["voucher"] if bill else 0.0, 8),
            "status": bill["status"] if bill else "",
        })
    total_spend = round(sum(item["totalSpend"] for item in billing_months), 8)
    latest_month = billing_months[-1] if billing_months else None

    files = [{"kind": "detail", "month": meta["month"], "file": meta["file"]} for meta in month_meta]
    if monthly_file:
        files.append({"kind": "monthly", "file": os.path.basename(monthly_file)})
    payload = {
        "schemaVersion": 1,
        "source": "glm-expense-bill-export",
        "currency": "CNY",
        "generatedAt": int(time.time() * 1000),
        "coverage": {
            "months": [meta["month"] for meta in month_meta],
            "firstDate": days[0]["date"] if days else None,
            "lastDate": days[-1]["date"] if days else None,
            "note": "Token/调用来自 GLM 费用明细（按天）导出，仅统计用量单位为 token 的行；应用组件与 Tokens 包只有金额，不计入 Token/调用；消费取月度账单合计。",
        },
        "totals": totals,
        "billing": {
            "months": billing_months,
            "totalSpend": total_spend,
            "monthSpend": latest_month["totalSpend"] if latest_month else 0.0,
            "month": latest_month["month"] if latest_month else None,
        },
        "byDay": days,
        "byModel": models,
        "files": files,
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    with open(args.output, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    print("wrote", args.output)
    print("coverage:", payload["coverage"]["months"], payload["coverage"]["firstDate"], "..", payload["coverage"]["lastDate"])
    for meta in month_meta:
        print("  %s rows=%d tokens=%d calls=%d detailCost=%.6f bill=%.6f" % (
            meta["month"], meta["rows"],
            sum(d["tokens"] for d in days if d["date"].startswith(meta["month"])),
            sum(d["requests"] for d in days if d["date"].startswith(meta["month"])),
            meta["detailCost"], meta["totalSpend"]))
    print("totals:", totals)
    print("billing: totalSpend=%.6f monthSpend=%.6f (%s)" % (total_spend, payload["billing"]["monthSpend"], payload["billing"]["month"]))
    print("models:", len(models), "days:", len(days))
    for warning in warnings:
        print("WARN:", warning)


if __name__ == "__main__":
    main()
