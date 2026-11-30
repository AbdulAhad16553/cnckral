"use client";

import React from "react";
import { Card } from "@/components/ui/card";
import AnimatedSkeleton from "../segments/AnimatedSkeleton";

const stagger = (ms: number) => ({ animationDelay: `${ms}ms` });

/**
 * Skeleton for a single machine card.
 * Matches the horizontal quotation card: image on the left, title, badges,
 * description, and price on the right.
 */
const MachineCardSkeleton = () => {
  return (
    <Card className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="grid grid-cols-1 items-center gap-4 p-3 sm:p-4 md:grid-cols-2 md:gap-6 lg:gap-8 lg:p-5">
        <div className="min-w-0">
          <AnimatedSkeleton
            className="w-full rounded-xl"
            style={{ ...stagger(0), aspectRatio: "4 / 3" }}
          />
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-center py-1 md:py-3">
          <AnimatedSkeleton
            className="h-7 w-3/4 max-w-md"
            style={stagger(50)}
          />
          <AnimatedSkeleton className="mt-2 h-3 w-40" style={stagger(100)} />
          <div className="mt-3 flex gap-2">
            <AnimatedSkeleton
              className="h-6 w-28 rounded-full"
              style={stagger(150)}
            />
            <AnimatedSkeleton
              className="h-6 w-32 rounded-full"
              style={stagger(180)}
            />
          </div>

          <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0 flex-1 space-y-2">
              <AnimatedSkeleton className="h-4 w-full" style={stagger(200)} />
              <AnimatedSkeleton className="h-4 w-5/6" style={stagger(230)} />
              <AnimatedSkeleton className="h-4 w-16" style={stagger(260)} />
            </div>
            <div className="flex shrink-0 flex-col items-end gap-2">
              <AnimatedSkeleton
                className="h-3 w-24"
                style={stagger(200)}
              />
              <AnimatedSkeleton
                className="h-8 w-32"
                style={stagger(240)}
              />
              <AnimatedSkeleton
                className="h-4 w-24"
                style={stagger(280)}
              />
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
};

export default MachineCardSkeleton;
