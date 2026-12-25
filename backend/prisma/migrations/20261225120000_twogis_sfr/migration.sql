-- Per-branch 2GIS key, and coordinates already bought from its geocoder.
ALTER TABLE "Branch" ADD COLUMN "twogisApiKey" TEXT;

CREATE TABLE "GeoPoint" (
    "query" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lon" DOUBLE PRECISION,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GeoPoint_pkey" PRIMARY KEY ("query")
);
