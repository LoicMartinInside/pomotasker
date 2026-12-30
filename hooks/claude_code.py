#!/usr/bin/env python3
"""Signale à PomoTasker l'état des sessions Claude Code.

    python3 hooks/claude_code.py install [DOSSIER_DE_DONNEES…]
    python3 hooks/claude_code.py uninstall

Sans dossier, ceux qui contiennent un data.json sont détectés (Linux, et Windows depuis WSL).
Une fois installé, Claude Code lance ce script à chaque événement. Il écrit <dossier>/claude/<session>.json :
identifiant de session, état, heures et nom du dossier de travail. Le texte des échanges n'est jamais enregistré.
Rien n'est écrit sur la sortie standard : Claude la lirait.
"""

import glob
import hashlib
import json
import os
import re
import shlex
import shutil
import sys
import tempfile
import time

try:
    import fcntl
except ImportError:  # Windows
    fcntl = None

EVENTS = [
    "UserPromptSubmit",
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "PostToolUseFailure",
    "Stop",
    "Interrupt",
    "SessionEnd",
]
SCRIPT_NAME = "pomotasker.py"
# Les outils lancés ensemble démarrent presque en même temps : au-delà, c'est que Claude a repris.
PARALLEL_MS = 3000
KEEP_DAYS = 14


def tool_key(event):
    name = event.get("tool_name", "")
    if name == "AskUserQuestion":  # les réponses sont ajoutées à l'entrée de l'outil
        return name
    content = json.dumps([name, event.get("tool_input")], sort_keys=True)
    return hashlib.sha256(content.encode()).hexdigest()[:16]


def next_state(current, event, now):
    """Nouvel état de la session, ou None s'il n'y a rien à changer."""
    name = event.get("hook_event_name")
    subagent = bool(event.get("agent_id"))
    if name == "UserPromptSubmit":
        folder = os.path.basename(os.path.normpath(event.get("cwd") or "")) or "?"
        return {"id": event["session_id"], "state": "running", "at": now, "promptAt": now, "folder": folder, "pending": []}
    if current is None:
        return None

    state, pending = current["state"], current.get("pending", [])

    def change(new_state, new_pending=()):
        at = current["at"] if new_state == state else now
        return {**current, "state": new_state, "at": at, "pending": list(new_pending)}

    if name == "PermissionRequest" or (name == "PreToolUse" and event.get("tool_name") == "AskUserQuestion"):
        key = tool_key(event)
        return None if key in pending else change("blocked", [*pending, key])
    if name == "PreToolUse":
        # Demande refusée puis reprise, ou réveil après une tâche de fond.
        resumed = state == "review" or (state == "blocked" and now - current["at"] > PARALLEL_MS)
        return change("running") if resumed and not subagent else None
    if name in ("PostToolUse", "PostToolUseFailure"):
        key = tool_key(event)
        if state != "blocked" or key not in pending:
            return None
        left = [k for k in pending if k != key]
        return change("blocked" if left else "running", left)
    if name in ("Stop", "Interrupt") and not subagent:
        return change("review") if state != "review" else None
    if name == "SessionEnd":
        return change("ended")
    return None


def read(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def write(path, value):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(value, f, ensure_ascii=False)
    for attempt in range(5):
        try:
            return os.replace(tmp, path)
        except PermissionError:  # fichier en cours de lecture sous Windows
            time.sleep(0.02 * (attempt + 1))
    os.remove(tmp)


def purge(folder):
    limit = time.time() - KEEP_DAYS * 86400
    for path in glob.glob(os.path.join(glob.escape(folder), "*.json")):
        if os.path.getmtime(path) < limit:
            os.remove(path)


def handle(event, data_dirs):
    session = event.get("session_id", "")
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", session):
        return
    folders = [os.path.join(d, "claude") for d in data_dirs if os.path.isdir(d)]
    if not folders:
        return
    # Des outils parallèles déclenchent des hooks simultanés.
    with open(os.path.join(tempfile.gettempdir(), f"pomotasker-{session}.lock"), "w") as lock:
        if fcntl:
            fcntl.flock(lock, fcntl.LOCK_EX)
        current = read(os.path.join(folders[0], f"{session}.json"))
        new = next_state(current, event, int(time.time() * 1000))
        if new:
            for folder in folders:
                write(os.path.join(folder, f"{session}.json"), new)
    if event.get("hook_event_name") == "SessionEnd":
        os.remove(lock.name)
        for folder in folders:
            purge(folder)


# --- Installation ---


def detect_dirs():
    base = os.environ.get("XDG_DATA_HOME") or os.path.expanduser("~/.local/share")
    candidates = [
        *glob.glob("/mnt/c/Users/*/AppData/Roaming/fr.pomotasker.desktop"),
        os.path.join(os.environ.get("APPDATA") or base, "fr.pomotasker.desktop"),
    ]
    candidates += [os.path.join(c, "dev") for c in candidates]
    return [c for c in candidates if os.path.isfile(os.path.join(c, "data.json"))]


def configure(data_dirs):
    """Remplace les hooks de PomoTasker dans settings.json (les retire si data_dirs est None)."""
    config = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.expanduser("~/.claude")
    settings_path = os.path.join(config, "settings.json")
    script = os.path.join(config, "hooks", SCRIPT_NAME)
    settings = {}
    if os.path.exists(settings_path):
        with open(settings_path, encoding="utf-8") as f:
            settings = json.load(f)  # illisible : on s'arrête sans rien modifier
        shutil.copy2(settings_path, settings_path + ".avant-pomotasker")

    hooks = settings.get("hooks", {})
    for event in list(hooks):
        for group in hooks[event]:
            group["hooks"] = [h for h in group["hooks"] if SCRIPT_NAME not in h.get("command", "")]
        hooks[event] = [g for g in hooks[event] if g["hooks"]]
        if not hooks[event]:
            del hooks[event]

    if data_dirs is not None:
        os.makedirs(os.path.dirname(script), exist_ok=True)
        shutil.copyfile(os.path.abspath(__file__), script)
        # « || true » : un code de sortie 2 (script introuvable, par exemple) bloquerait Claude.
        command = " ".join(["python3", *map(shlex.quote, [script, *data_dirs])]) + " >/dev/null 2>&1 || true"
        for event in EVENTS:
            hooks.setdefault(event, []).append({"hooks": [{"type": "command", "command": command, "timeout": 5}]})
    settings["hooks"] = hooks
    if not hooks:
        del settings["hooks"]
    target = os.path.realpath(settings_path)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target + ".tmp", "w", encoding="utf-8") as f:
        json.dump(settings, f, indent=2, ensure_ascii=False)
        f.write("\n")
    os.replace(target + ".tmp", target)
    if data_dirs is None and os.path.exists(script):
        os.remove(script)


def main(args):
    if args[:1] == ["install"]:
        dirs = [os.path.abspath(d) for d in args[1:]] or detect_dirs()
        if not dirs:
            sys.exit("Aucune donnée PomoTasker trouvée : lancez l'application une fois, ou indiquez son dossier de données.")
        configure(dirs)
        print("Hooks installés. États écrits dans :", *dirs, sep="\n  ")
    elif args == ["uninstall"]:
        configure(None)
        print("Hooks retirés.")
    else:
        handle(json.load(sys.stdin), args)


if __name__ == "__main__":
    main(sys.argv[1:])
