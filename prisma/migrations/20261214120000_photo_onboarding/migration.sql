-- Rows are created for new registrations only. No document, score or trust data.
CREATE TABLE "PhotoOnboarding" (
  "userId" INTEGER NOT NULL,
  "completedAt" TIMESTAMP(3),
  CONSTRAINT "PhotoOnboarding_pkey" PRIMARY KEY ("userId"),
  CONSTRAINT "PhotoOnboarding_userId_fkey" FOREIGN KEY ("userId")
    REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
