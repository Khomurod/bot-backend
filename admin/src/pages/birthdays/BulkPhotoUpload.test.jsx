/**
 * Birthdays → Employees → "Upload many photos": a ZIP read in the browser,
 * every photo matched by file name and shown, nothing sent before Save, an
 * employee who already has a photo kept unless "Replace" is ticked. Made-up
 * names; the ZIP is built here.
 */
import React from "react";
import {
  afterAll, beforeAll, beforeEach, expect, test, vi,
} from "vitest";
import {
  fireEvent, render, screen, waitFor,
} from "@testing-library/react";
import { zipSync } from "fflate";
import BulkPhotoUpload from "./BulkPhotoUpload";
import * as api from "../../api";

vi.mock("../../api", () => ({ uploadCompanyEmployeePhoto: vi.fn() }));

const STAFF = [
  { id: 1, first_name: "JAVOHIR", last_name: "TESTGANIYEV", has_photo: false },
  { id: 2, first_name: "TESTBEK", last_name: "NAMUNOV", has_photo: true },
  { id: 3, first_name: "DILNOZA", last_name: "SAMPLOVA", has_photo: false },
];

const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
beforeAll(() => {
  URL.createObjectURL = vi.fn(() => "blob:preview");
  URL.revokeObjectURL = vi.fn();
});
afterAll(() => {
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});
beforeEach(() => { vi.clearAllMocks(); });

/**
 * Bytes made with THIS realm's Uint8Array: fflate tells a file from a folder
 * by `instanceof Uint8Array`, and TextEncoder's arrays (strToU8) come from
 * Node's realm under jsdom, so they would read as folders here (never in a
 * browser, where there is one realm).
 */
const strToU8 = (text) => new Uint8Array([...text].map((c) => c.charCodeAt(0)));

function folderZip() {
  // A folder inside the ZIP, as Windows makes it; fflate nests folders as objects.
  const bytes = zipSync({
    "AI Pics of Employees": {
      "TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI.png": strToU8("png-1"),
      "Testbek Namunov.jpg": strToU8("jpg-2"),
      "UNKNOWN PERSON.jpg": strToU8("jpg-x"),
      "readme.txt": strToU8("not a photo"),
    },
    __MACOSX: { "AI Pics of Employees": { "._Testbek Namunov.jpg": strToU8("junk") } },
  });
  return new File([bytes], "AI Pics of Employees.zip", { type: "application/zip" });
}

async function chooseZip() {
  const onDone = vi.fn().mockResolvedValue();
  render(<BulkPhotoUpload employees={STAFF} onDone={onDone} onClose={() => {}} />);
  fireEvent.change(screen.getByLabelText("Choose a ZIP or photos"), { target: { files: [folderZip()] } });
  await waitFor(() => expect(screen.getByText("3 photo(s) · 2 matched · 1 not matched")).toBeInTheDocument());
  return onDone;
}

test("the ZIP's photos are listed with their match; junk and other files are left out; nothing is sent yet", async () => {
  await chooseZip();
  expect(screen.getByLabelText("Employee for TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI.png")).toHaveValue("1");
  expect(screen.getByLabelText("Employee for Testbek Namunov.jpg")).toHaveValue("2");
  expect(screen.getByLabelText("Employee for UNKNOWN PERSON.jpg")).toHaveValue("");
  expect(screen.getByText("Has a photo — kept")).toBeInTheDocument();
  expect(screen.queryByText(/readme/)).toBeNull();
  expect(api.uploadCompanyEmployeePhoto).not.toHaveBeenCalled();
});

test("SAVE sends the matched photos one by one — an existing photo is kept unless Replace is ticked", async () => {
  api.uploadCompanyEmployeePhoto.mockResolvedValue({ ok: true });
  const onDone = await chooseZip();
  fireEvent.change(screen.getByLabelText("Employee for UNKNOWN PERSON.jpg"), { target: { value: "3" } });
  fireEvent.click(screen.getByRole("button", { name: "Save 2 photo(s)" }));
  await waitFor(() => expect(screen.getByText(/2 photo\(s\) saved/)).toBeInTheDocument());
  const sent = api.uploadCompanyEmployeePhoto.mock.calls.map(([id, file]) => [id, file.name, file.type]);
  expect(sent).toEqual([
    [1, "TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI.png", "image/png"],
    [3, "UNKNOWN PERSON.jpg", "image/jpeg"],
  ]);
  expect(onDone).toHaveBeenCalled();
});

test("REPLACE ticked also sends the photo of someone who has one; a failure is named, the rest still saved", async () => {
  api.uploadCompanyEmployeePhoto.mockImplementation(async (id) => {
    if (id === 2) throw new Error("That file could not be read as a photo");
    return { ok: true };
  });
  await chooseZip();
  fireEvent.click(screen.getByLabelText(/Replace photos employees already have/));
  fireEvent.click(screen.getByRole("button", { name: "Save 2 photo(s)" }));
  await waitFor(() => expect(screen.getByText(/1 photo\(s\) saved/)).toBeInTheDocument());
  expect(screen.getByText(/Testbek Namunov\.jpg: That file could not be read as a photo/)).toBeInTheDocument();
});
