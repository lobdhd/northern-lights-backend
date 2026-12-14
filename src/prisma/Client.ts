import "dotenv/config";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { PrismaClient }from "../generated/prisma/client.js";

// MARK: Database Configuration
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
throw new Error("DATABASE_URL is required");
}
const url = new URL(databaseUrl);
if (url.protocol !== "mysql:" || !url.hostname || !url.pathname.slice(1)) {
throw new Error("DATABASE_URL must be a valid MySQL connection URL");
}

// MARK: Prisma Adapter
const adapter = new PrismaMariaDb({
host: url.hostname,
port: Number(url.port || 3306),
user: decodeURIComponent(url.username),
password: decodeURIComponent(url.password),
database: decodeURIComponent(url.pathname.slice(1)),
connectionLimit: 10,
});

// MARK: Prisma Client
export const prisma = new PrismaClient({ adapter });
