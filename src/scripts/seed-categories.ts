import { readFile } from "node:fs/promises";
import { z } from "zod";
import { prisma } from "../prisma/Client.js";

// MARK: Validation
const categorySchema = z.object({
  code: z.string().min(1).max(80),
  name: z.string().min(1).max(150),
  description: z.string().nullable().optional(),
  defaultPriority: z.enum(["LOW", "NORMAL", "HIGH", "CRITICAL"]),
  sortOrder: z.number().int().nonnegative(),
});

const categoriesSchema = z.array(categorySchema);

// MARK: Seed
async function main() {
  const filePath = new URL("../../data/categories.json", import.meta.url);
  const content = await readFile(filePath, "utf-8");
  const categories = categoriesSchema.parse(JSON.parse(content));

  console.log("========================================");
  console.log(" Northern Lights — Categories Seed");
  console.log("========================================");
  console.log(`Категорий в JSON: ${categories.length}`);

  const result = await prisma.ticketCategory.createMany({
    data: categories.map((category) => ({
      ...category,
      isActive: true,
    })),
    skipDuplicates: true,
  });

  const total = await prisma.ticketCategory.count();

  console.log("----------------------------------------");
  console.log(`Создано: ${result.count}`);
  console.log(`Пропущено: ${categories.length - result.count}`);
  console.log(`Всего категорий в БД: ${total}`);
  console.log("Заполнение завершено.");
}

main()
  .catch((error: unknown) => {
    console.error("Ошибка заполнения категорий:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });