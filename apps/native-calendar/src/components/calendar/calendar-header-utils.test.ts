import { formatCalendarHeaderTitle } from "./calendar-header-utils";

const TODAY = new Date(2022, 11, 3);

describe("formatCalendarHeaderTitle", () => {
  it("names only the month in the current year", () => {
    expect(formatCalendarHeaderTitle(new Date(2022, 7, 18), TODAY)).toEqual({
      month: "August",
      year: null,
    });
  });

  it("adds the year outside the current one", () => {
    expect(formatCalendarHeaderTitle(new Date(2021, 7, 18), TODAY)).toEqual({
      month: "August",
      year: "2021",
    });
  });

  it("keeps the picker date's own day at month and year boundaries", () => {
    expect(formatCalendarHeaderTitle(new Date(2023, 0, 1), TODAY)).toEqual({
      month: "January",
      year: "2023",
    });
    expect(
      formatCalendarHeaderTitle(new Date(2022, 11, 31, 23, 59), TODAY),
    ).toEqual({
      month: "December",
      year: null,
    });
  });
});
