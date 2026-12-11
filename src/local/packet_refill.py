"""Experiment: preserve all selected lines, merge adjacent excerpts, then spend freed tokens."""
import json
import re
from collections import Counter


def terms(text):
    text = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text)
    return set(re.findall(r"[a-z]{3,}", text.lower()))


def combined(spans):
    # Put a merged interval at its earliest original rank. Merge only matching symbols.
    result = []
    for rank, (file, symbol, start, end) in enumerate(spans):
        matches = [r for r in result
                   if r[1:3] == (file, symbol) and start <= r[4] + 1 and end >= r[3] - 1]
        for r in matches:
            rank, start, end = min(rank, r[0]), min(start, r[3]), max(end, r[4])
            result.remove(r)
        result.append((rank, file, symbol, start, end))
    return [r[1:] for r in sorted(result)]


def refill(packet, request, enc, included):
    chunks = request["chunks"]
    lines = {}
    for chunk in chunks:
        for n, line in enumerate(chunk["content"].split("\n"), chunk["startLine"]):
            lines[chunk["file"], n] = line
    count = lambda s: len(enc.encode(s, disallowed_special=()))
    measure = lambda obj: count(json.dumps(obj, ensure_ascii=False, indent=2))
    limit = request["maxTokens"] - 24
    before = [(p["file"], p["symbol"], p["startLine"], p["endLine"])
              for p in packet["jumpTargets"]]
    spans = combined(before)

    def render(spans):
        bodies = ["Query: " + request["query"]]
        pointers = []
        for file, symbol, start, end in spans:
            bodies.append(f"FILE {file}:{start}-{end}\n" +
                          "\n".join(f"{n}: {lines[file,n]}" for n in range(start, end + 1)))
            pointers.append(dict(file=file, symbol=symbol, startLine=start, endLine=end))
        return {**packet, "content": "\n\n".join(bodies), "jumpTargets": pointers}

    def seen(spans):
        return {(f, n) for f, _, a, b in spans for n in range(a, b + 1)}

    used = seen(spans)
    assert used == seen(before)
    current = render(spans)
    cost = measure(current)
    if cost > limit:
        return packet
    query = terms(request["query"])
    frequency = Counter(t for c in chunks for t in terms(c["content"]) & query)
    for chunk_index, ch in enumerate(chunks[:10]):
        if limit - cost < 20:
            break
        file, first, symbol = ch["file"], ch["startLine"], ch["symbol"]
        end = first + len(ch["content"].split("\n")) - 1
        n = first
        while n <= end:
            if (file, n) in used:
                n += 1
                continue
            start = n
            while n <= end and (file, n) not in used:
                n += 1
            last = n - 1
            def preview(a, b):
                selected = combined(spans + [(file, symbol, a, b)])
                candidate = render(selected)
                return selected, candidate, measure(candidate)

            selected, candidate, size = preview(start, last)
            if size > limit:
                # Pick a contiguous, query-relevant excerpt; final serialized sizing is exact.
                line_terms = [terms(lines[file, i]) & query for i in range(start, last + 1)]
                costs = [count(json.dumps(f"{i}: {lines[file,i]}\n", ensure_ascii=False)[1:-1])
                         for i in range(start, last + 1)]
                pointer = dict(file=file, symbol=symbol, startLine=start, endLine=last)
                overhead = count(json.dumps(pointer, ensure_ascii=False, indent=2)) + count(f"FILE {file}:{start}-{last}")
                options = []
                for left in range(len(costs)):
                    tokens, words = 0, set()
                    for right in range(left, len(costs)):
                        tokens += costs[right]
                        if tokens > limit - cost:
                            break
                        words |= line_terms[right]
                        width = right - left + 1
                        if width >= 3 and words:
                            a, b = start + left, start + right
                            isolated = (file, a-1) not in used and (file, b+1) not in used
                            if tokens + (overhead if isolated else 0) > limit - cost + 4:
                                continue
                            relevance = sum(1 / frequency[t] for t in sorted(words))
                            options.append((relevance, width, -left, right))
                for _, _, neg_left, right in sorted(options, reverse=True)[:10]:
                    a, b = start - neg_left, start + right
                    selected, candidate, size = preview(a, b)
                    if size <= limit:
                        # If an excerpt starts just inside a block, include its opening line
                        # so callbacks and exception handlers retain their enclosing operation.
                        if a > start and b > a + 2:
                            previous = lines[file, a - 1]
                            first_line = lines[file, a]
                            indentation = lambda line: len(line) - len(line.lstrip())
                            if (previous.rstrip().endswith(("{", ":"))
                                    and indentation(previous) < indentation(first_line)):
                                for stop in range(b, a + (b - a) * 3 // 4, -1):
                                    adjusted = preview(a - 1, stop)
                                    if adjusted[2] <= limit:
                                        selected, candidate, size = adjusted
                                        break
                        break
            if size <= limit:
                spans, current, cost = selected, candidate, size
                used = seen(spans)
                included.add(chunk_index)
    current["metadata"] = {**packet["metadata"], "deferredLocations": len(chunks) - len(included)}
    assert seen(before) <= used
    return current
