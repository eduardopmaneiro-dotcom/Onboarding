-- CreateTable
CREATE TABLE "CareerPlanImport" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "plan" JSONB NOT NULL,
    "decisions" JSONB,
    "status" TEXT NOT NULL DEFAULT 'CARREGADO',
    "effectiveFrom" TIMESTAMP(3),
    "summary" JSONB,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedById" TEXT,
    "appliedAt" TIMESTAMP(3),

    CONSTRAINT "CareerPlanImport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CareerPlanImport_sha256_idx" ON "CareerPlanImport"("sha256");

