#!/usr/bin/env python3
"""Génère THIRD_PARTY_LICENSES.txt : licences des bibliothèques embarquées dans l'application.

    npm run licenses      (à relancer après un changement de dépendance)

Couvre les paquets npm de production, Tailwind CSS (sa feuille de base est dans le CSS produit) et les crates
Rust utilisées sous Windows et Linux, hors outils de compilation et de test.
"""

import json
import os
import re
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGETS = ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"]
LICENSE_FILE = re.compile(r"(licen[cs]e|copying|notice|unlicense|copyright)", re.I)
# Crates publiées sans leur texte de licence, repris d'une crate du même dépôt.
SAME_REPOSITORY = {"alloc-stdlib": "alloc-no-stdlib"}

MIT = """Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""

HEADER = """LICENCES DES COMPOSANTS TIERS DE POMOTASKER

PomoTasker est placé sous CC0 1.0 (voir LICENSE). Cette licence ne s'applique pas aux composants ci-dessous,
qui restent soumis à la leur. Quand un composant propose plusieurs licences au choix, dont la MIT, la MIT est retenue.

Le code source de chaque composant, y compris ceux sous MPL-2.0, utilisés sans modification, est disponible à
l'adresse indiquée. Fichier généré par scripts/licences.py : ne pas modifier à la main.
"""


def run(*command):
    return subprocess.run(command, cwd=ROOT, check=True, capture_output=True, text=True).stdout


def texts(folder, license_id):
    names = sorted(f for f in os.listdir(folder) if LICENSE_FILE.match(f) and os.path.isfile(os.path.join(folder, f)))
    choice = re.search(r"\bOR\b|/", license_id) and "AND" not in license_id
    if choice and "MIT" in license_id:
        names = [f for f in names if "MIT" in f.upper()] or names
    result = []
    for name in names:
        with open(os.path.join(folder, name), encoding="utf-8", errors="replace") as f:
            text = "\n".join(line.rstrip() for line in f.read().lstrip("\ufeff").splitlines()).strip("\n")
        if text:
            result.append(text)
    return result


def npm_components():
    lock = json.loads(run("npm", "ls", "--omit=dev", "--all", "--json", "--long"))
    folders = {os.path.join(ROOT, "node_modules", "tailwindcss")}

    def walk(node):
        for dep in node.get("dependencies", {}).values():
            if dep.get("path"):
                folders.add(dep["path"])
            walk(dep)

    walk(lock)
    for folder in folders:
        with open(os.path.join(folder, "package.json"), encoding="utf-8") as f:
            package = json.load(f)
        name, version = package["name"], package["version"]
        yield name, version, package["license"], f"https://www.npmjs.com/package/{name}/v/{version}", folder, []


def cargo_components():
    for target in TARGETS:
        meta = json.loads(
            run("cargo", "metadata", "--locked", "--format-version=1", "--manifest-path=src-tauri/Cargo.toml", f"--filter-platform={target}")
        )
        packages = {p["id"]: p for p in meta["packages"]}
        nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
        root = meta["resolve"]["root"]
        seen, stack = set(), [root]
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack += [d["pkg"] for d in nodes[current]["deps"] if any(k["kind"] is None for k in d["dep_kinds"])]
        for p in (packages[i] for i in seen - {root}):
            url = f"https://crates.io/crates/{p['name']}/{p['version']}"
            yield p["name"], p["version"], p["license"] or "?", url, os.path.dirname(p["manifest_path"]), p["authors"]


def main():
    components = {(c[0], c[1], c[3]): c for c in [*npm_components(), *cargo_components()]}
    components = [components[k] for k in sorted(components, key=lambda k: (k[0].lower(), k))]
    folder_of = {c[0]: c[4] for c in components}
    groups, missing = {}, []
    for name, version, license_id, url, folder, authors in components:
        found = texts(folder, license_id) or texts(folder_of.get(SAME_REPOSITORY.get(name), folder), license_id)
        if not found and "MIT" in license_id:
            owners = ", ".join(re.sub(r"\s*<.*?>", "", a) for a in authors) or f"les auteurs de {name}"
            found = [f"MIT License\n\nCopyright (c) {owners}\n\n{MIT}"]
        if not found and license_id == "MPL-2.0":
            found = texts(folder_of["dtoa-short"], license_id)
        if not found:
            missing.append(f"{name} {version} ({license_id})")
        for text in found:
            groups.setdefault(text, []).append(f"{name} {version} — {license_id}\n    {url}")
    extra = os.path.join(ROOT, "scripts", "licences-supplementaires.txt")
    with open(extra, encoding="utf-8") as f:
        sections = [f.read().strip()]
    if missing:
        sys.exit("Texte de licence introuvable : " + ", ".join(missing))
    sections += ["\n".join(names) + "\n\n" + text for text, names in groups.items()]
    line = "\n\n" + "=" * 100 + "\n\n"
    with open(os.path.join(ROOT, "THIRD_PARTY_LICENSES.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(HEADER.strip() + line + line.join(sections) + "\n")
    print(f"{len(components)} composants, {len(groups)} textes de licence.")


if __name__ == "__main__":
    main()
