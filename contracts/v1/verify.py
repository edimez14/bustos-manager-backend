import argparse
import json
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012


DIRECTORY = Path(__file__).parent
parser = argparse.ArgumentParser()
parser.add_argument("--baseline", type=Path)
arguments = parser.parse_args()
api = json.loads((DIRECTORY / "openapi.json").read_text())
fixtures = json.loads((DIRECTORY / "fixtures.json").read_text())
schemas = api["components"]["schemas"]
uri = (DIRECTORY / "openapi.json").resolve().as_uri()
registry = Registry().with_resource(uri, Resource.from_contents(api, default_specification=DRAFT202012))
assert fixtures.keys() == schemas.keys(), "Each v1 schema requires a fixture."
for name, schema in schemas.items():
    Draft202012Validator.check_schema(schema)
    Draft202012Validator(
        {"$ref": f"{uri}#/components/schemas/{name}"},
        registry=registry,
        format_checker=FormatChecker(),
    ).validate(fixtures[name])

if arguments.baseline:
    baseline = json.loads(arguments.baseline.read_text())
    for group in ("paths", "webhooks"):
        for name, definition in baseline.get(group, {}).items():
            assert api[group].get(name) == definition, f"Incompatible v1 {group}: {name}"
    for name, schema in baseline["components"]["schemas"].items():
        assert schemas.get(name) == schema, f"Incompatible v1 schema: {name}"

print(f"Contrato v1: {len(schemas)} fixtures válidas")
