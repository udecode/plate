'use client';

// biome-ignore lint/performance/noBarrelFile: This adapter owns one stable tooltip API across registry bases.
export {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/registry/bases/radix/ui/tooltip';
