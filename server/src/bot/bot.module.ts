import { Module } from "@nestjs/common";
import { ReservationsModule } from "../reservations/reservations.module";
import { CatalogModule } from "../catalog/catalog.module";
import { LoyaltyApiService } from "./loyalty-api.service";
import { UpdatesService } from "./updates.service";

/**
 * Витрина бота: команды, каталог, заявки + кнопки статусов. Акции/бонусы
 * в боте не показываются (решение владелицы 11.11.2026) — их витрина
 * только в мини-приложении; подписки и авторассылка не переносятся
 * (38-ФЗ ст. 7 — активное продвижение никотинсодержащей продукции;
 * решение за владельцем). Карта лояльности — служебный блок без витрины:
 * статус привязки и заявка на привязку для доставки кодов подтверждения.
 */
@Module({
  imports: [ReservationsModule, CatalogModule],
  providers: [LoyaltyApiService, UpdatesService],
})
export class BotModule {}
