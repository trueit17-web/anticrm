"""Collects SFR client service addresses from the regional branch pages of
sfr.gov.ru into backend/src/data/sfrOffices.json.

    python backend/scripts/sfr_offices.py <folder for downloaded pages>

Pages already in the folder are not downloaded again (empty it to refresh).
Run it again after failures: the site often times out on the first attempt."""
import glob, html, json, os, re, sys, time, urllib.request

SLUGS = """altaikr amur arkhangelsk astrakhan belgorod bryansk vladimir volgograd vologda voronezh habarovsk zabbal
ivanovo irkutsk kbr kaliningrad kaluga kamchatka kchr kuzbass kirov kostroma krasnodar krasnoyarsk kurgan kursk spb
lipeck magadan moscow murmansk nizhnynovgorod novgorod novosibirsk omsk orenburg orel penza perm primorye pskov adygea
altai bashkortostan buryatia dagestan ingush kalmikia karelia komi mariel mordovia sakha alania tatarstan tuva
khakasia rostov ryazan samara saratov sakhalin sverdlovsk smolensk stavropol tambov tver tomsk tula tyumen udmurtia
ulyanovsk hmao chelyabinsk chechnya chuvashia chukotka yanao yaroslavl""".split()

pages = sys.argv[1]
os.makedirs(pages, exist_ok=True)
for slug in SLUGS:
    path = os.path.join(pages, slug + ".html")
    if os.path.exists(path) and os.path.getsize(path):
        continue
    try:
        request = urllib.request.Request(f"https://sfr.gov.ru/branches/{slug}/", headers={"User-Agent": "Mozilla/5.0"})
        body = urllib.request.urlopen(request, timeout=60).read()
        open(path, "wb").write(body)
    except OSError as error:
        print(slug, "failed:", error)
    time.sleep(3)


def clean(text):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", text))).strip()


rows = []
for path in sorted(glob.glob(os.path.join(pages, "*.html"))):
    slug = os.path.basename(path)[:-5]
    for block in open(path, encoding="utf-8").read().split('<div class="re-container__item">')[1:]:
        name = re.search(r"re-container__trigger[^>]*>(.*?)</button>", block, re.S)
        address = re.search(r'region-ks-list__data--address">(.*?)</p>', block, re.S)
        if name and address and clean(address.group(1)):
            postal = re.compile(r"^\d{6}[\s,]*")
            rows.append([slug, clean(name.group(1)), postal.sub("", clean(address.group(1))).rstrip(" .,")])

out = os.path.join(os.path.dirname(__file__), "..", "src", "data", "sfrOffices.json")
with open(out, "w", encoding="utf-8", newline="\n") as f:
    f.write("[\n" + ",\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n]\n")
print(len(rows), "offices in", len({r[0] for r in rows}), "regions")
