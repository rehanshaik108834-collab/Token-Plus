"""Offline comparison of the two simulator HTTP endpoints. Only synthetic examples."""
import json
import time
import uuid
from urllib.request import Request, urlopen
import pandas as pd

regression = [
    ("three rotis with dal", [("rotis", "3"), ("dal", None)]),
    ("I had 1 cup of yogurt", [("yogurt", "1 cup")]),
    ("an apple and two eggs", [("apple", "1"), ("eggs", "2")]),
    ("some rice, chutney", [("rice", None), ("chutney", None)]),
    ("a bowl of oats", [("oats", "1 bowl")]),
    ("200 g paneer and 2 slices of toast", [("paneer", "200 g"), ("toast", "2 slices")]),
    ("half cup milk", [("milk", "0.5 cup")]),
    ("1.5 cups tea", [("tea", "1.5 cups")]),
    ("a few almonds", [("almonds", None)]),
    ("250ml milk", [("milk", "250 ml")]),
    ("rice and a small bowl of dal", [("rice", None), ("dal", "1 small bowl")]),
    ("2 eggs & toast", [("eggs", "2"), ("toast", None)]),
    ("banana", [("banana", None)]),
    ("1 dosa with some curry", [("dosa", "1"), ("curry", None)]),
    ("2 boiled eggs", [("boiled eggs", "2")]),
    ("I ate four dates", [("dates", "4")]),
]

diagnostic = [
    ("I had five grapes", [("grapes", "5")]),
    ("six crackers and hummus", [("crackers", "6"), ("hummus", None)]),
    ("1 plate noodles with tea", [("noodles", "1 plate"), ("tea", None)]),
    ("two slices of bread", [("bread", "2 slices")]),
    ("some soup", [("soup", None)]),
    ("2 bananas and 1 cup of curd", [("bananas", "2"), ("curd", "1 cup")]),
    ("one glass of juice", [("juice", "1 glass")]),
    ("100g tofu", [("tofu", "100 g")]),
    ("a few cashews", [("cashews", None)]),
    ("I ate 2 chapatis with a large bowl of curry", [("chapatis", "2"), ("curry", "1 large bowl")]),
    ("a pear, some nuts", [("pear", "1"), ("nuts", None)]),
    ("3 pieces of chicken", [("chicken", "3 pieces")]),
    ("oats with milk", [("oats", None), ("milk", None)]),
    ("yogurt 200 g", [("yogurt", "200 g")]),
    ("one and a half cups of rice", [("rice", "1.5 cups")]),
    ("2 x dosa", [("dosa", "2")]),
]

holdout = [
    ("I had three pancakes", [("pancakes","3")]),
    ("almonds and some raisins", [("almonds",None),("raisins",None)]),
    ("2 x tacos", [("tacos","2")]),
    ("milk 120ml", [("milk","120 ml")]),
    ("1.5 bowls of soup", [("soup","1.5 bowls")]),
    ("one and a half cups of pasta", [("pasta","1.5 cups")]),
    ("one cup coffee and a muffin", [("coffee","1 cup"),("muffin","1")]),
    ("vegetable biryani", [("vegetable biryani",None)]),
    ("2 apples, 3 oranges", [("apples","2"),("oranges","3")]),
    ("a small plate of fries with ketchup", [("fries","1 small plate"),("ketchup",None)]),
    ("a little butter", [("butter",None)]),
    ("4 slices of cucumber", [("cucumber","4 slices")]),
    ("two boiled potatoes", [("boiled potatoes","2")]),
    ("a bowl of soup & bread", [("soup","1 bowl"),("bread",None)]),
    ("100 grams of lentils", [("lentils","100 grams")]),
    ("toast with peanut butter", [("toast",None),("peanut butter",None)]),
]

def predict(port, text):
    payload = {"model": "meal-draft", "messages": [{"role": "user", "content": text}], "stream": True}
    attempt = str(uuid.uuid4())
    request = Request(f"http://127.0.0.1:{port}/chat", data=json.dumps(payload).encode(),
                      headers={"Content-Type": "application/json", "X-Attempt-ID": attempt})
    start = time.perf_counter()
    with urlopen(request, timeout=4) as r:
        assert r.headers["x-attempt-id"] == attempt
        cost = int(r.headers["x-simulated-charge"]) / 10000
        frames = r.read().decode().strip().split("\n\n")
    ms = (time.perf_counter() - start) * 1000
    assert frames[-1] == "data: [DONE]"
    foods = json.loads(json.loads(frames[0][6:])["text"])
    return {f["name"]: f["portion"] for f in foods}, ms, cost

if __name__ == "__main__":
    import sys
    cases = regression + diagnostic if "--regression" in sys.argv else holdout
    rows = []
    for port in (4181, 4182):
        for text, expected in cases:
            actual, ms, cost = predict(port, text)
            rows.append(dict(provider=port, correct=actual == dict(expected), ms=ms, cost=cost,
                invented=sum(p is not None and dict(expected).get(n) != p for n,p in actual.items()),
                missed=sum(p is None and actual.get(n, False) is not None for n,p in expected),
                extra=sum(p is None and dict(expected).get(n) is not None for n,p in actual.items())))
    df = pd.DataFrame(rows)
    for provider, group in df.groupby("provider"):
        hits = int(group.correct.sum())
        print(provider, "exact", hits, "/", len(group), "invented", group.invented.sum(),
              "missed", group.missed.sum(), "extra", group.extra.sum(),
              "median_ms", round(group.ms.median(), 2), "p95_ms", round(group.ms.quantile(.95), 2),
              "simulated_INR_per_correct", round(group.cost.sum()/hits, 2) if hits else "undefined")
