"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { AgencyForm } from "@/components/forms/agency-form";
import { useToast } from "@/hooks/use-toast";

interface AgencySettingsPageProps {
  agency: {
    id: string;
    name: string;
    timezone: string;
    aiEnabled: boolean;
  };
}

export default function AgencySettingsPage({ agency }: AgencySettingsPageProps) {
  const [isLoading, setIsLoading] = useState(false);
  const router = useRouter();
  const { toast } = useToast();

  const handleUpdateAgency = async (data: { name: string; timezone: string; aiEnabled?: boolean }) => {
    setIsLoading(true);
    try {
      const response = await fetch("/api/agency/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      const payload = (await response.json().catch(() => ({}))) as { error?: string };

      if (!response.ok) {
        throw new Error(payload.error || "Failed to update agency settings.");
      }

      toast({
        title: "Success",
        description: "Agency settings updated successfully.",
      });
      router.refresh();
    } catch (error) {
      toast({
        title: "Error",
        description: error instanceof Error ? error.message : "Failed to update agency settings.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="container mx-auto py-8">
      <div className="mb-8">
        <h1 className="text-3xl font-bold">Agency Settings</h1>
        <p className="text-muted-foreground">
          Manage your agency&apos;s configuration and preferences.
        </p>
        <div className="mt-3 inline-flex items-center rounded-full border border-border/60 px-3 py-1 text-xs">
          AI insights: {agency.aiEnabled ? "Enabled" : "Disabled"}
        </div>
      </div>

      <AgencyForm
        initialData={{
          name: agency.name,
          timezone: agency.timezone,
          aiEnabled: agency.aiEnabled,
        }}
        onSubmit={handleUpdateAgency}
        isLoading={isLoading}
        submitLabel="Update Agency"
      />
    </div>
  );
}
