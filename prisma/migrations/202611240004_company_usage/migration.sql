-- CreateTable
CREATE TABLE "CompanyUsageCounter" (
    "companyId" UUID NOT NULL,
    "metric" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CompanyUsageCounter_pkey" PRIMARY KEY ("companyId","metric","period")
);

-- AddForeignKey
ALTER TABLE "CompanyUsageCounter" ADD CONSTRAINT "CompanyUsageCounter_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

