import { Module } from "@nestjs/common";
import { CatalogModule } from "../catalog/catalog.module";
import { ReservationsController } from "./reservations.controller";
import { ReservationsService } from "./reservations.service";
import { ReservationsStore } from "./reservations.store";
import { RateLimitService } from "../common/rate-limit.service";
import { IdempotencyService } from "../common/idempotency.service";

@Module({
  imports: [CatalogModule],
  controllers: [ReservationsController],
  providers: [ReservationsService, ReservationsStore, RateLimitService, IdempotencyService],
  exports: [ReservationsService],
})
export class ReservationsModule {}
