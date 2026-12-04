import { expect, it } from "vitest";
import { ApiError } from "../api/client";
import { attachmentName, restoreFailure } from "./backup";

it("takes the file name from Content-Disposition, without a path, else the fallback", () => {
  expect(attachmentName("attachment; filename=octopushy-20261203-101500.opyb")).toBe("octopushy-20261203-101500.opyb");
  expect(attachmentName(`attachment; filename="a b.opyb"; filename*=UTF-8''a%20c.opyb`)).toBe("a c.opyb");
  expect(attachmentName("attachment; filename=../../etc/x.opyb")).toBe("x.opyb");
  expect(attachmentName("attachment")).toBe("octopushy-backup.opyb");
  expect(attachmentName(null)).toBe("octopushy-backup.opyb");
});

it("names a restore failure by its type, never by its title", () => {
  const refused = (status: number, type: string | null, title = "Anything") => new ApiError(status, { status, type, title }, "");
  expect(restoreFailure(refused(400, "urn:octopushy:backup:truncated"))).toMatch(/cut short/);
  expect(restoreFailure(refused(400, "urn:octopushy:backup:newer-format"))).toMatch(/later Octopushy release/);
  expect(restoreFailure(refused(413, null))).toMatch(/larger than this server accepts/);
  expect(restoreFailure(refused(400, null, "Send the passphrase field first."))).toMatch(/upload was not accepted/);
  expect(restoreFailure(refused(415, null))).toMatch(/upload was not accepted/);
  expect(restoreFailure(refused(429, null))).toMatch(/Wait 15 minutes/);
  expect(restoreFailure(refused(500, null, "Some other problem."))).toBe("Some other problem.");
});
