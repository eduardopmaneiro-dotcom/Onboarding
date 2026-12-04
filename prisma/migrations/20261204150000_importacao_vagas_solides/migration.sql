-- CreateTable
CREATE TABLE "JobImport" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "rows" JSONB NOT NULL,
    "decisions" JSONB,
    "status" TEXT NOT NULL DEFAULT 'CARREGADO',
    "summary" JSONB,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),

    CONSTRAINT "JobImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JobImport_sha256_idx" ON "JobImport"("sha256");

