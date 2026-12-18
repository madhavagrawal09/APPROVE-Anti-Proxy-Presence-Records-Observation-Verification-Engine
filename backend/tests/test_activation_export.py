import csv
import io

from openpyxl import load_workbook

from app.activation_export import activation_file


def test_activation_spreadsheets_preserve_code_and_treat_names_as_text():
    row = ("00012", "+Demo Name", "A-test-code")
    csv_result = activation_file(5, "csv", [row])
    data = list(csv.reader(io.StringIO(csv_result.body.decode("utf-8-sig"))))
    assert data[1] == ["00012", "'+Demo Name", "A-test-code"]

    xlsx = activation_file(5, "xlsx", [row])
    sheet = load_workbook(io.BytesIO(xlsx.body), read_only=True).active
    assert tuple(c.value for c in sheet[2]) == row
    assert all(c.data_type == "s" for c in sheet[2])
    assert "no-store" in xlsx.headers["cache-control"]
