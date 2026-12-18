"""One-time enrollment credentials sent only in the roster confirmation response."""
import csv
import io

from fastapi import Response
from openpyxl import Workbook

from app.reports import spreadsheet_text

COLUMNS = ("Enrollment number", "Student name", "Activation code")
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def activation_file(batch_id, file_format, rows):
    if file_format == "csv":
        output = io.StringIO(newline="")
        writer = csv.writer(output, quoting=csv.QUOTE_ALL)
        writer.writerow(COLUMNS)
        for number, name, code in rows:
            writer.writerow((spreadsheet_text(number), spreadsheet_text(name), code))
        content, media_type = output.getvalue().encode("utf-8-sig"), "text/csv"
    else:
        output = io.BytesIO()
        book = Workbook()
        sheet = book.active
        sheet.title = "Activation codes"
        sheet.append(COLUMNS)
        sheet.freeze_panes = "A2"
        for row_index, values in enumerate(rows, start=2):
            for column_index, value in enumerate(values, start=1):
                sheet.cell(row=row_index, column=column_index, value=value).data_type = "s"
        for column, width in (("A", 22), ("B", 32), ("C", 48)):
            sheet.column_dimensions[column].width = width
        book.save(output)
        content, media_type = output.getvalue(), XLSX
    return Response(content, media_type=media_type, headers={
        "Cache-Control": "no-store, private",
        "Content-Disposition": f'attachment; filename="roster-{batch_id}-activation-codes.{file_format}"',
        "X-Content-Type-Options": "nosniff",
    })
