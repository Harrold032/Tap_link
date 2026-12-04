require("dotenv").config();

const fs = require("fs");
const { createClient } = require("@supabase/supabase-js");

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY,
  {
    auth: {
      autoRefreshToken: false,
      persistSession: false
    }
  }
);

const tables = [
  "accounts",
  "administrators",
  "sections",
  "students",
  "subjects",
  "attendance_records"
];

async function migrate() {
  const data = JSON.parse(
    fs.readFileSync("./tap-link-export.json", "utf8")
  );

  console.log("Checking Supabase tables...");

  // Prevent accidental overwriting of existing records.
  for (const table of tables) {
    const { count, error } = await supabase
      .from(table)
      .select("*", { count: "exact", head: true });

    if (error) throw new Error(`${table}: ${error.message}`);

    if (count !== 0) {
      throw new Error(
        `${table} already contains ${count} records. Migration stopped.`
      );
    }
  }

  console.log("All destination tables are empty.");
  console.log("Starting migration...\n");

  for (const table of tables) {
    const rows = data[table] || [];

    if (!Array.isArray(rows)) {
      throw new Error(`Invalid export data for ${table}`);
    }

    if (rows.length === 0) {
      console.log(`${table}: 0 records, skipped.`);
      continue;
    }

    const { error } = await supabase
      .from(table)
      .insert(rows);

    if (error) {
      throw new Error(`${table}: ${error.message}`);
    }

    console.log(`${table}: ${rows.length} records imported.`);
  }

  console.log("\nMigration completed successfully!");
}

migrate().catch(error => {
  console.error("\nMigration stopped:", error.message);
  process.exitCode = 1;
});