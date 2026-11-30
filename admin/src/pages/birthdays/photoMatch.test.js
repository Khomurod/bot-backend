/**
 * Which employee a photo is, from its file name (photoMatch.js). The names
 * are made up, in the shape of the owner's folder: "SURNAME GIVEN FATHER
 * O'G'LI.png", and a few "Given Surname.jpg".
 */
import { expect, test } from "vitest";
import {
  canonWord, isImageName, matchPhotos, mimeOf, nameWords,
} from "./photoMatch";

const STAFF = [
  { id: 1, first_name: "SHUKRULLO", last_name: "TESTG'ANIYEV" },
  { id: 2, first_name: "JAVOHIR", last_name: "TESTGANIYEV" },
  { id: 3, first_name: "TESTULLOKH", last_name: "SAMPLAYEV" },
  { id: 4, first_name: "OYBEK", last_name: "TESTKMADJANOV" },
  { id: 5, first_name: "SAMPLEMUHAMMAD", last_name: "" },
  { id: 6, first_name: "TESTBEK", last_name: "NAMUNOV" },
  { id: 7, first_name: "AZIZ", last_name: "KARIMOV" },
  { id: 8, first_name: "AZIZ", last_name: "KARIMOV" },
];
const files = (...names) => names.map((name) => ({ name }));
const by = (rows) => rows.map((r) => [r.name, r.employeeId, r.status]);

test("a word is compared without apostrophes, case, accents or the usual spelling differences", () => {
  expect(canonWord("TESTG'ANIYEV")).toBe(canonWord("testganiyev"));
  expect(canonWord("TESTULLOKH")).toBe(canonWord("TESTULLOX"));
  expect(canonWord("DJAMPLOV")).toBe(canonWord("JAMPLOV"));
  expect(nameWords("TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI")).toEqual(["TESTGANIEV", "JAVOHIR", "ULUGBEK"]);
  expect(nameWords("NAMUNOVA SAMPLEXON AKBAR QIZI")).toEqual(["NAMUNOVA", "SAMPLEXON", "AKBAR"]);
});

test("the owner's folder: surname first or given name first, father's name and o'g'li ignored", () => {
  const rows = matchPhotos(files(
    "TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI.png",
    "TESTG'ANIYEV SHUKRULLO G'ULOMJON O'G'LI.png",
    "SAMPLAYEV TESTULLOX NABIBULLO O'G'LI.png",
    "Testbek Namunov.jpg",
  ), STAFF);
  expect(by(rows)).toEqual([
    ["TESTGANIYEV JAVOHIR ULUG'BEK O'G'LI.png", 2, "matched"],
    ["TESTG'ANIYEV SHUKRULLO G'ULOMJON O'G'LI.png", 1, "matched"],
    ["SAMPLAYEV TESTULLOX NABIBULLO O'G'LI.png", 3, "matched"],
    ["Testbek Namunov.jpg", 6, "matched"],
  ]);
});

test("one letter off in a long name still matches; a short name must be exact", () => {
  expect(matchPhotos(files("TESTMADJANOV OYBEK ERKIN O'G'LI.png"), STAFF)[0].employeeId).toBe(4);
  expect(matchPhotos(files("KARIMOV AZIM.jpg"), STAFF)[0].status).toBe("none");
});

test("a surname alone never matches; a given name alone is offered to check", () => {
  expect(matchPhotos(files("TESTGANIYEV.png"), STAFF)[0].status).toBe("none");
  expect(by(matchPhotos(files("SAMPLEMUHAMMAD QODIROV.jpg"), STAFF))).toEqual([["SAMPLEMUHAMMAD QODIROV.jpg", 5, "check"]]);
});

test("two people who fit equally are left to choose; one person twice keeps the first photo", () => {
  expect(by(matchPhotos(files("KARIMOV AZIZ.jpg"), STAFF))).toEqual([["KARIMOV AZIZ.jpg", null, "ambiguous"]]);
  expect(by(matchPhotos(files("Testbek Namunov.jpg", "Testbek Namunov (1).jpg"), STAFF))).toEqual([
    ["Testbek Namunov.jpg", 6, "matched"],
    ["Testbek Namunov (1).jpg", null, "duplicate"],
  ]);
});

test("only photos are taken from a ZIP: no folders' junk, no hidden files", () => {
  expect(isImageName("AI Pics of Employees/TESTGANIYEV JAVOHIR.png")).toBe(true);
  expect(isImageName("__MACOSX/AI Pics/._TESTGANIYEV.png")).toBe(false);
  expect(isImageName("notes.txt")).toBe(false);
  expect(mimeOf("a.JPG")).toBe("image/jpeg");
  expect(mimeOf("a.webp")).toBe("image/webp");
});
