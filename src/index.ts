import {Plugin, PluginConfigService, OnPluginUninstall} from "@wocker/core";
import {RedisController} from "./controller/RedisController";
import {RedisService} from "./services/RedisService";


@Plugin({
    name: "redis",
    controllers: [RedisController],
    providers: [
        PluginConfigService,
        RedisService
    ]
})
export default class RedisPlugin implements OnPluginUninstall {
    public constructor(
        protected readonly redisService: RedisService
    ) {}

    public async onPluginUninstall(): Promise<void> {
        await this.redisService.uninstall();
    }
}
