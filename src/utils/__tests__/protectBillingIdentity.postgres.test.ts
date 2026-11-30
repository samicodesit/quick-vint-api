import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

it("allows only the server to change a profile's billing identity", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE TABLE public.profiles (
        email text,
        stripe_customer_id text,
        stripe_subscription_id text,
        display_name text
      );
      GRANT SELECT, UPDATE ON public.profiles TO anon, authenticated;
      INSERT INTO public.profiles VALUES ('owner@example.com', 'cus_old', 'sub_old', 'Owner');
    `);
    await db.exec(
      readFileSync(
        "migrations/2026-11-30_protect_billing_identity.sql",
        "utf8",
      ),
    );

    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      for (const column of [
        "email",
        "stripe_customer_id",
        "stripe_subscription_id",
      ]) {
        await expect(
          db.exec(`UPDATE public.profiles SET ${column} = 'other'`),
        ).rejects.toMatchObject({ code: "42501" });
      }
      await db.exec("UPDATE public.profiles SET display_name = 'Updated'");
    }

    await db.exec(`
      RESET ROLE;
      UPDATE public.profiles
        SET email = 'updated@example.com',
            stripe_customer_id = 'cus_new',
            stripe_subscription_id = 'sub_new';
    `);
    expect((await db.query("SELECT * FROM public.profiles")).rows).toEqual([
      {
        email: "updated@example.com",
        stripe_customer_id: "cus_new",
        stripe_subscription_id: "sub_new",
        display_name: "Updated",
      },
    ]);
  } finally {
    await db.close();
  }
});
