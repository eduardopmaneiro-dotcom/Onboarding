-- CreateEnum
CREATE TYPE "IntegrationJobStatus" AS ENUM ('PENDENTE', 'ENVIADO', 'FALHOU', 'CANCELADO');

-- AlterEnum
ALTER TYPE "Role" ADD VALUE 'COLABORADOR';

-- AlterTable
ALTER TABLE "Position" ADD COLUMN     "mergedIntoId" TEXT;

-- CreateTable
CREATE TABLE "ExternalLink" (
    "id" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "externalId" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'LOCAL',
    "lastSyncedAt" TIMESTAMP(3),
    "lastPayloadHash" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExternalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationJob" (
    "id" TEXT NOT NULL,
    "system" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "status" "IntegrationJobStatus" NOT NULL DEFAULT 'PENDENTE',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "httpStatus" INTEGER,
    "lastError" TEXT,
    "response" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "IntegrationJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ExternalLink_system_entityType_externalId_idx" ON "ExternalLink"("system", "entityType", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "ExternalLink_system_entityType_entityId_key" ON "ExternalLink"("system", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "IntegrationJob_system_status_nextAttemptAt_idx" ON "IntegrationJob"("system", "status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "IntegrationJob_entityType_entityId_idx" ON "IntegrationJob"("entityType", "entityId");

