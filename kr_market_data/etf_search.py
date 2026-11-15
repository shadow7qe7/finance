"""Boolean constituent search over each ETF's latest saved PDF snapshot."""
import json
from decimal import Decimal, InvalidOperation
from pathlib import Path
import re
import sqlite3
import unicodedata

from .etf_holdings_storage import open_catalog, latest_snapshots


def parse_expression(expression):
    if not isinstance(expression, str) or len(expression) > 500:
        raise ValueError("검색식은 500자 이하로 입력하세요.")
    tokens = []
    index = 0
    while index < len(expression):
        char = expression[index]
        if char.isspace():
            index += 1
            continue
        if char in "()":
            tokens.append((char, char));index += 1
        elif char == '"':
            try:
                term, length = json.JSONDecoder().raw_decode(expression[index:])
            except ValueError:
                raise ValueError('큰따옴표가 닫혔는지 확인하세요. 예: "SK 하이닉스"') from None
            tokens.append(("TERM", term.strip()));index += length
        else:
            match = re.match(r'[^\s()"]+', expression[index:])
            word = match.group()
            tokens.append((word.upper() if word.upper() in ("AND", "OR", "NOT") else "TERM", word))
            index += len(word)
        if len(tokens) > 100:
            raise ValueError("검색 조건이 너무 많습니다. 조건을 줄여 주세요.")
    for kind, value in tokens:
        if kind == "TERM" and (not value or len(value) > 100 or any(ord(c) < 32 for c in value)):
            raise ValueError("구성종목 이름 또는 코드를 1~100자로 입력하세요.")
    if not tokens:
        return None
    position = 0

    def peek(kind):
        return position < len(tokens) and tokens[position][0] == kind

    def primary(depth=0):
        nonlocal position
        if depth > 16:
            raise ValueError("괄호 또는 NOT 중첩은 16단계까지 가능합니다.")
        if peek("NOT"):
            position += 1
            return ("NOT", primary(depth + 1))
        if peek("("):
            position += 1
            node = disjunction(depth + 1)
            if not peek(")"):
                raise ValueError("닫는 괄호가 필요합니다.")
            position += 1
            return node
        if peek("TERM"):
            node = tokens[position];position += 1
            return node
        raise ValueError("AND·OR·NOT 뒤에 구성종목 조건을 입력하세요.")

    def conjunction(depth):
        nonlocal position
        node = primary(depth)
        while peek("AND"):
            position += 1
            node = ("AND", node, primary(depth))
        return node

    def disjunction(depth):
        nonlocal position
        node = conjunction(depth)
        while peek("OR"):
            position += 1
            node = ("OR", node, conjunction(depth))
        return node

    result = disjunction(0)
    if position != len(tokens):
        raise ValueError("조건 사이에 AND·OR를 넣고 괄호 짝을 확인하세요.")
    return result


def normalized(text):
    return "".join(unicodedata.normalize("NFKC", text).casefold().split())


def matches_term(term, item):
    term = normalized(term)
    code = normalized(item.get("code", ""))
    aliases = {code}
    if re.fullmatch(r"kr7[0-9a-z]{8}[0-9]", code):
        aliases.add(code[3:9])
    if re.fullmatch(r"kr7[0-9a-z]{8}[0-9]", term):
        term = term[3:9]
    identifier = bool(re.fullmatch(r"[0-9a-z]{6}|[a-z]{2}[0-9a-z]{10}", term) and any(c.isdigit() for c in term))
    return term in aliases or (not identifier and term in normalized(item.get("name", "")))


def expression_terms(node, positive=True):
    if node is None:
        return [], []
    if node[0] == "TERM":
        return [node[1]], [node[1]] if positive else []
    if node[0] == "NOT":
        return expression_terms(node[1], not positive)
    a, ap = expression_terms(node[1], positive)
    b, bp = expression_terms(node[2], positive)
    return list(dict.fromkeys(a + b)), list(dict.fromkeys(ap + bp))


def evaluate(node, present):
    if node is None:
        return True
    if node[0] == "TERM":
        return present[node[1]]
    if node[0] == "NOT":
        return not evaluate(node[1], present)
    if node[0] == "AND":
        return evaluate(node[1], present) and evaluate(node[2], present)
    return evaluate(node[1], present) or evaluate(node[2], present)


def constituent_weight(holdings, indices):
    total = Decimal(0)
    for index in indices:
        try:
            value = Decimal(str(holdings[index].get("weight")))
        except InvalidOperation:
            return None
        if not value.is_finite():
            return None
        total += value
    return format(total, "f")


def search_etfs(root, expression="", offset=0, limit=50, sort="ticker", weight_term=""):
    tree = parse_expression(expression)
    terms, positive = expression_terms(tree)
    if sort not in ("ticker", "weight_desc", "weight_asc"):
        raise ValueError("지원하지 않는 ETF 정렬 방식입니다.")
    if weight_term and weight_term not in positive:
        raise ValueError("비중 기준은 검색식의 포함 조건에서 선택하세요.")
    if type(offset) is not int or offset < 0 or type(limit) is not int or not 1 <= limit <= 100:
        raise ValueError("검색 페이지 범위가 올바르지 않습니다.")
    root = Path(root).resolve()
    names, known = {}, set()
    if (root / "catalog.sqlite").exists():
        db = sqlite3.connect((root / "catalog.sqlite").as_uri() + "?mode=ro", uri=True)
        try:
            for ticker, name in db.execute("SELECT ticker,name FROM snapshots WHERE market='ETF' ORDER BY as_of"):
                known.add(ticker)
                if name:
                    names[ticker] = name
        finally:
            db.close()
    result = {"query": expression, "total": 0, "offset": offset, "limit": limit, "items": [],
              "positive_terms": positive, "sort": sort, "weight_term": weight_term,
              "searched_etfs": 0, "known_etfs": len(known), "missing_etfs": len(known),
              "oldest_date": None, "latest_date": None, "older_etfs": 0, "failed_etfs": 0}
    db = open_catalog(root)
    if db is None:
        return result
    try:
        # One read transaction keeps the latest snapshots and attempt flags consistent
        # even while another process is collecting more dates.
        rows = latest_snapshots(db)
        attempts = {row["ticker"]: dict(row) for row in db.execute("""SELECT a.* FROM attempts a JOIN
            (SELECT ticker,MAX(as_of) as_of FROM attempts GROUP BY ticker) latest USING(ticker,as_of)""")}
    finally:
        db.close()
    known.update(attempts)
    available, found = [], []
    for row in rows:
        holdings = json.loads(row["items_json"])
        # Empty/unknown holdings cannot establish NOT membership.
        if not holdings:
            continue
        available.append(row)
        hits = {term: [i for i, item in enumerate(holdings) if matches_term(term, item)] for term in terms}
        if not evaluate(tree, {term: bool(indices) for term, indices in hits.items()}):
            continue
        evidence = sorted({index for term in positive for index in hits[term]})
        weight_indices = hits[weight_term] if weight_term else evidence
        weight = constituent_weight(holdings, weight_indices) if positive else None
        failure = attempts.get(row["ticker"], {}).get("status") == "failed"
        found.append({"ticker": row["ticker"], "name": names.get(row["ticker"], row["ticker"]),
                      "as_of": row["as_of"], "holdings_count": len(holdings), "latest_attempt_failed": failure,
                      "sort_weight": weight,
                      "matched_count": len(evidence), "matched_holdings": [holdings[index] for index in evidence[:12]]})
    if sort != "ticker":
        direction = -1 if sort == "weight_desc" else 1
        found.sort(key=lambda item: (item["sort_weight"] is None,
                   direction * Decimal(item["sort_weight"] or "0"), item["ticker"]))
    known.update(row["ticker"] for row in available)
    latest = max((row["as_of"] for row in available), default=None)
    result.update(total=len(found), items=found[offset:offset + limit], searched_etfs=len(available),
                  known_etfs=len(known), missing_etfs=len(known) - len(available),
                  oldest_date=min((row["as_of"] for row in available), default=None), latest_date=latest,
                  older_etfs=sum(row["as_of"] != latest for row in available),
                  failed_etfs=sum(attempts.get(row["ticker"], {}).get("status") == "failed" for row in available))
    return result
