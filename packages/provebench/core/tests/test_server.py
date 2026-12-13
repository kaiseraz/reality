import asyncio

from provebench import server


def call(name, **args):
    return asyncio.run(server.server.call_tool(name, args))


def test_an_agent_session_end_to_end(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "OUT_ROOT", str(tmp_path))
    server.new_bench("Spacer")
    r = server.run_build123d(
        "s = Cylinder(10, 12, align=(Align.CENTER, Align.CENTER, Align.MIN)) - Cylinder(4, 30)\n"
        'bench.add("spacer", s, material="nylon")'
    )
    assert r["ok"], r
    bore = server.find_face("spacer", [4, 0, 6], type="cylinder", radius=4)
    assert server.annotate("Bore", "diameter", [bore], claim=8.0)["measured"] == 8.0
    warn = server.annotate("Height", "length", ["spacer"], claim=10.0, axis="z")
    assert "warning" in warn
    out = server.save()
    assert out["folder"].endswith("spacer")
    statuses = {l["label"]: l["status"] for l in out["labels"]}
    assert statuses == {"Bore": "verified", "Height": "mismatch"}
    assert not out["ok"]


def test_errors_come_back_as_text():
    server.new_bench("Broken")
    r = server.run_build123d("bench.add('x', Box(1, 1))")
    assert not r["ok"] and "Error" in r["error"]


def test_tools_are_listed():
    names = {t.name for t in asyncio.run(server.server.list_tools())}
    assert {"new_bench", "run_build123d", "list_faces", "find_face", "annotate", "set_explode", "save",
            "go_live", "say", "preview", "publish", "finish"} <= names


def test_the_recipes_in_the_instructions_run_and_pass(tmp_path, monkeypatch):
    """What the instructions show an agent must run as written, and its claims must hold."""
    monkeypatch.setattr(server, "OUT_ROOT", str(tmp_path))
    text = server.INSTRUCTIONS.split("More kinds of result")[1].split("A claim without a check")[0]
    code = []
    for line in text.splitlines()[1:]:
        if "from provebench." in line:
            code.append(line[line.index("from provebench."):].split("   (")[0].strip())
        elif line.startswith("      "):
            code.append(line.strip())
    code = [c.replace('goal="…"', 'goal="g"').replace('"…"', '"x"') for c in code]
    server.new_bench("Recipes")
    assert server.go_live("Bot")["ok"]
    r = server.run_build123d(
        "from build123d import Box\n"
        'bench.add("tank", Box(10, 10, 10), group="stage1", material="aluminium")\n'
        'bench.twice("tj", "T", 63.4, 63.4, method_a="a", method_b="b")\n' + "\n".join(code)
    )
    assert r["ok"], r.get("error")
    server.say("checking")
    pub = server.publish("all kinds")
    assert pub["ok"], pub["failed"]
    done = server.finish("done")
    assert done["state"] == "done"
