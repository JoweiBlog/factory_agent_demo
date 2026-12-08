CREATE TABLE `conversations` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`title` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `drafts` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`conversationId` text NOT NULL,
	`entity` text NOT NULL,
	`operation` text NOT NULL,
	`targetId` text,
	`targetRevision` integer,
	`values` text NOT NULL,
	`resultId` text,
	FOREIGN KEY (`conversationId`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `formulas` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`name` text NOT NULL,
	`scenario` text NOT NULL,
	`expression` text NOT NULL,
	`useCount` integer DEFAULT 0 NOT NULL,
	`lastUsed` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`conversationId` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`draftId` text,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`conversationId`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `messages_conversation` ON `messages` (`conversationId`,`id`);--> statement-breakpoint
CREATE TABLE `orders` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`customer` text NOT NULL,
	`product` text NOT NULL,
	`quantity` integer NOT NULL,
	`dueDate` text NOT NULL,
	`status` text NOT NULL,
	`notes` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `quote_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`quoteId` text NOT NULL,
	`quoteRevision` integer NOT NULL,
	`status` text NOT NULL,
	`formulaId` text,
	`expression` text NOT NULL,
	`parameters` text NOT NULL,
	`cents` integer NOT NULL,
	`currency` text NOT NULL,
	FOREIGN KEY (`quoteId`) REFERENCES `quotes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `quote_snapshots_quote` ON `quote_snapshots` (`quoteId`,`quoteRevision`);--> statement-breakpoint
CREATE TABLE `quotes` (
	`id` text PRIMARY KEY NOT NULL,
	`createdAt` integer NOT NULL,
	`updatedAt` integer NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`customer` text NOT NULL,
	`product` text NOT NULL,
	`scenario` text NOT NULL,
	`formulaId` text,
	`expression` text NOT NULL,
	`parameters` text NOT NULL,
	`cents` integer NOT NULL,
	`currency` text NOT NULL,
	`status` text NOT NULL,
	`notes` text NOT NULL,
	FOREIGN KEY (`formulaId`) REFERENCES `formulas`(`id`) ON UPDATE no action ON DELETE no action
);
