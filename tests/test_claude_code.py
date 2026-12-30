import json
import os
import subprocess
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPT = os.path.join(ROOT, "hooks", "claude_code.py")
sys.path.insert(0, os.path.dirname(SCRIPT))
from claude_code import next_state  # noqa: E402


def ev(name, **extra):
    return {"hook_event_name": name, "session_id": "s1", "cwd": "/projets/demo", **extra}


def bash(name, command, **extra):
    return ev(name, tool_name="Bash", tool_input={"command": command}, **extra)


def play(*events):
    """Joue (heure en ms, événement) et renvoie l'état final."""
    state = None
    for now, event in events:
        state = next_state(state, event, now) or state
    return state


START = (0, ev("UserPromptSubmit", prompt="secret"))


class Etats(unittest.TestCase):
    def test_autorisation_puis_reprise(self):
        blocked = play(START, (10, bash("PreToolUse", "ls")), (20, bash("PermissionRequest", "ls")))
        self.assertEqual((blocked["state"], blocked["at"]), ("blocked", 20))
        self.assertEqual(next_state(blocked, bash("PostToolUse", "ls"), 900)["state"], "running")

    def test_outils_paralleles(self):
        s = play(START, (10, bash("PermissionRequest", "a")), (20, bash("PermissionRequest", "b")), (30, bash("PostToolUse", "c")))
        self.assertEqual(s["state"], "blocked", "un autre outil qui se termine ne débloque pas")
        s = play(START, (10, bash("PermissionRequest", "a")), (20, bash("PermissionRequest", "b")), (30, bash("PostToolUse", "a")))
        self.assertEqual((s["state"], s["at"]), ("blocked", 10))
        self.assertEqual(next_state(s, bash("PostToolUse", "b"), 40)["state"], "running")

    def test_question_puis_reponse(self):
        ask = lambda name, **i: ev(name, tool_name="AskUserQuestion", tool_input=i)
        s = play(START, (10, ask("PreToolUse", q="?")))
        self.assertEqual(s["state"], "blocked")
        self.assertEqual(next_state(s, ask("PostToolUse", q="?", answers="x"), 50)["state"], "running")

    def test_refus_puis_reprise_mais_pas_par_un_sous_agent(self):
        s = play(START, (10, bash("PermissionRequest", "a")))
        self.assertIsNone(next_state(s, bash("PreToolUse", "b"), 100), "outil parallèle")
        self.assertIsNone(next_state(s, bash("PreToolUse", "b", agent_id="x"), 9000))
        self.assertEqual(next_state(s, bash("PreToolUse", "b"), 9000)["state"], "running")

    def test_fin(self):
        s = play(START, (10, ev("Stop")))
        self.assertEqual(s["state"], "review")
        self.assertIsNone(next_state(play(START), ev("Stop", agent_id="x"), 10))
        self.assertEqual(play(START, (10, ev("Interrupt")))["state"], "review")
        self.assertEqual(next_state(s, bash("PreToolUse", "a"), 99)["state"], "running", "réveil par une tâche de fond")
        self.assertEqual(next_state(s, ev("SessionEnd"), 99)["state"], "ended")
        self.assertIsNone(next_state(None, ev("Stop"), 10), "session ouverte avant l'installation")


class Script(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = os.path.join(tmp.name, "données de l'app")
        self.config = os.path.join(tmp.name, "claude")
        os.makedirs(self.dir)
        os.makedirs(self.config)
        self.settings = os.path.join(self.config, "settings.json")
        self.env = {**os.environ, "CLAUDE_CONFIG_DIR": self.config}

    def script(self, *args):
        subprocess.run([sys.executable, SCRIPT, *args], env=self.env, check=True, stdout=subprocess.DEVNULL)

    def load(self, path):
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def test_installation_fidele_et_reversible(self):
        mine = {"type": "command", "command": "mon-hook"}
        before = {"theme": "dark", "hooks": {"Stop": [{"hooks": [mine]}]}}
        with open(self.settings, "w", encoding="utf-8") as f:
            json.dump(before, f)
        self.script("install", self.dir)
        self.script("install", self.dir)
        after = self.load(self.settings)
        self.assertEqual(after["theme"], "dark")
        self.assertEqual(len(after["hooks"]["Stop"]), 2, "pas de doublon")

        command = after["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"]
        run = lambda: subprocess.run(command, shell=True, input=json.dumps(START[1]), text=True, capture_output=True)
        result = run()
        self.assertEqual((result.returncode, result.stdout), (0, ""))
        with open(os.path.join(self.dir, "claude", "s1.json"), encoding="utf-8") as f:
            content = f.read()
        self.assertNotIn("secret", content)
        self.assertEqual(json.loads(content)["folder"], "demo")

        os.remove(os.path.join(self.config, "hooks", "pomotasker.py"))
        self.assertEqual(run().returncode, 0, "un script absent ne bloque pas Claude")
        self.script("uninstall")
        self.assertEqual(self.load(self.settings), before)


if __name__ == "__main__":
    unittest.main()
