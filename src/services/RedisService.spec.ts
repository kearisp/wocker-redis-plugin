import {describe, it, expect, beforeAll, afterEach, jest} from "@jest/globals";
import Path from "path";
import {vol} from "memfs";
import {
    ApplicationContext,
    DockerService,
    PluginConfigService,
    FILE_SYSTEM_DRIVER_KEY,
    PLUGIN_DIR_KEY,
    WOCKER_DATA_DIR_KEY
} from "@wocker/core";
import DockerModule from "@wocker/docker-module";
import DockerMockModule, {Fixtures} from "@wocker/docker-mock-module";
import {Test} from "@wocker/testing";
import {RedisService} from "./RedisService";
import {StorageType} from "../types";
import {MIGRATION_MARKER} from "../env";


describe("RedisService", (): void => {
    const ROOT_DIR = Path.join(__dirname, "..", "..");
    const fixtures = Fixtures.fromPath(Path.join(ROOT_DIR, "fixtures"));

    let context: ApplicationContext
    let redisService: RedisService;

    beforeAll(async (): Promise<void> => {
        vol.reset();

        context = await Test
            .createTestingModule({
                imports: [
                    DockerModule
                ],
                providers: [
                    RedisService,
                    PluginConfigService,
                    {
                        provide: PLUGIN_DIR_KEY,
                        useValue: "/wocker-test/plugins/redis"
                    },
                    {
                        provide: "PROXY_SERVICE",
                        useValue: {
                            start: async () => undefined
                        }
                    }
                ]
            })
            .overrideProvider(FILE_SYSTEM_DRIVER_KEY).useValue(vol)
            .overrideProvider(WOCKER_DATA_DIR_KEY).useValue("/wocker-test")
            .overrideModule(DockerModule).useModule(DockerMockModule.withFixtures(fixtures))
            .build();

        redisService = context.get(RedisService);
    });

    it("should create, start, list, stop and destroy a service", async (): Promise<void> => {
        await redisService.create({
            name: "test",
            storage: StorageType.FS,
            containerPort: 16379
        });

        expect(redisService.config.hasService("test")).toBe(true);
        expect(redisService.config.default).toBe("test");

        await redisService.start("test");

        const dockerService = context.get(DockerService);

        const runningContainer = await dockerService.getContainer("redis-test.ws");

        expect(runningContainer).not.toBeNull();

        const runningInspect = await runningContainer!.inspect();

        expect(runningInspect.State.Running).toBe(true);

        const list = await redisService.getListTable();

        expect(list).toContain("test (default)");

        await redisService.stop("test");

        const stoppedContainer = await dockerService.getContainer("redis-test.ws");

        expect(stoppedContainer).toBeNull();

        await redisService.destroy("test", true, true);

        expect(redisService.config.hasService("test")).toBe(false);
    });

    it("should remove the running container itself when destroying, without a prior stop", async (): Promise<void> => {
        await redisService.create({
            name: "direct-destroy",
            storage: StorageType.FS,
            containerPort: 16381
        });

        await redisService.start("direct-destroy");

        const dockerService = context.get(DockerService);

        const containerBeforeDestroy = await dockerService.getContainer("redis-direct-destroy.ws");

        expect(containerBeforeDestroy).not.toBeNull();
        expect((await containerBeforeDestroy!.inspect()).State.Running).toBe(true);

        await redisService.destroy("direct-destroy", true, true);

        const containerAfterDestroy = await dockerService.getContainer("redis-direct-destroy.ws");

        expect(containerAfterDestroy).toBeNull();
    });

    it("should not create a local container for an external service", async (): Promise<void> => {
        await redisService.create({
            name: "external",
            host: "redis.example.com"
        });

        await redisService.start("external");

        const dockerService = context.get(DockerService);
        const container = await dockerService.getContainer("redis-external.ws");

        expect(container).toBeNull();

        await redisService.destroy("external", true, true);
    });

    it("should start a container with --requirepass when a password is set", async (): Promise<void> => {
        await redisService.create({
            name: "secured",
            storage: StorageType.FS,
            containerPort: 16380,
            password: "s3cret"
        });

        await redisService.start("secured");

        const dockerService = context.get(DockerService);
        const container = await dockerService.getContainer("redis-secured.ws");

        expect(container).not.toBeNull();

        const inspect = await container!.inspect();

        expect(inspect.State.Running).toBe(true);
        expect(redisService.config.getService("secured").password).toBe("s3cret");

        await redisService.stop("secured");
        await redisService.destroy("secured", true, true);
    });

    describe("data directory", (): void => {
        const OLD_DIR = "/wocker-test/plugins/redis/moved";
        const NEW_DIR = "/wocker-test/db/redis/moved";

        const mockMigration = (statusCode: number = 0) => {
            const dockerService = context.get(DockerService);
            const createContainer = dockerService.createContainer.bind(dockerService);

            return jest.spyOn(dockerService, "createContainer").mockImplementation(async (params) => {
                if(params.name !== "redis-moved-migration.ws") {
                    return createContainer(params);
                }

                return {
                    start: async () => {
                        if(statusCode === 0) {
                            vol.cpSync(OLD_DIR, NEW_DIR, {recursive: true});
                            vol.rmSync(`${OLD_DIR}/dump.rdb`);
                        }
                    },
                    wait: async () => ({StatusCode: statusCode}),
                    logs: async () => Buffer.from("No space left on device")
                } as any;
            });
        };

        const createService = () => redisService.create({
            name: "moved",
            storage: StorageType.FS,
            containerPort: 16382
        });

        afterEach(async (): Promise<void> => {
            jest.restoreAllMocks();

            await redisService.destroy("moved", true, true);

            expect(vol.existsSync(OLD_DIR)).toBe(false);
            expect(vol.existsSync(NEW_DIR)).toBe(false);
        });

        it("should keep data of a new service in db/redis", async (): Promise<void> => {
            const spy = mockMigration();

            await createService();
            await redisService.start("moved");

            expect(spy).toHaveBeenCalledTimes(1);
            expect(spy.mock.calls[0][0].volumes).toEqual([`${NEW_DIR}:/data`]);
            expect(vol.existsSync(OLD_DIR)).toBe(false);
        });

        it("should move data from the old directory and recreate the running container", async (): Promise<void> => {
            await createService();
            await redisService.start("moved");

            vol.mkdirSync(OLD_DIR, {recursive: true});
            vol.writeFileSync(`${OLD_DIR}/dump.rdb`, "data");

            const spy = mockMigration();

            await redisService.start("moved");

            expect(spy.mock.calls.map(([params]) => params.volumes)).toEqual([
                [`${OLD_DIR}:/old`, `${NEW_DIR}:/new`],
                [`${NEW_DIR}:/data`]
            ]);
            expect(vol.existsSync(OLD_DIR)).toBe(false);
            expect(vol.readFileSync(`${NEW_DIR}/dump.rdb`, "utf8")).toBe("data");
        });

        it("should not overwrite data in the new directory", async (): Promise<void> => {
            const spy = mockMigration();

            await createService();

            vol.mkdirSync(OLD_DIR, {recursive: true});
            vol.mkdirSync(NEW_DIR, {recursive: true});
            vol.writeFileSync(`${OLD_DIR}/dump.rdb`, "old");
            vol.writeFileSync(`${NEW_DIR}/dump.rdb`, "new");

            await expect(redisService.start("moved")).rejects.toThrow("is not empty");

            expect(spy).not.toHaveBeenCalled();
            expect(vol.readFileSync(`${OLD_DIR}/dump.rdb`, "utf8")).toBe("old");
            expect(vol.readFileSync(`${NEW_DIR}/dump.rdb`, "utf8")).toBe("new");
        });

        it("should repeat an interrupted move", async (): Promise<void> => {
            mockMigration();

            await createService();

            vol.mkdirSync(OLD_DIR, {recursive: true});
            vol.mkdirSync(NEW_DIR, {recursive: true});
            vol.writeFileSync(`${OLD_DIR}/dump.rdb`, "data");
            vol.writeFileSync(`${NEW_DIR}/dump.rdb`, "da");
            vol.writeFileSync(`${NEW_DIR}/${MIGRATION_MARKER}`, "");

            await redisService.start("moved");

            expect(vol.existsSync(OLD_DIR)).toBe(false);
            expect(vol.readFileSync(`${NEW_DIR}/dump.rdb`, "utf8")).toBe("data");
        });

        it("should keep the old directory and not start redis when the move fails", async (): Promise<void> => {
            const spy = mockMigration(1);

            await createService();

            vol.mkdirSync(OLD_DIR, {recursive: true});
            vol.writeFileSync(`${OLD_DIR}/dump.rdb`, "data");

            await expect(redisService.start("moved")).rejects.toThrow("No space left on device");

            expect(spy).toHaveBeenCalledTimes(1);
            expect(vol.readFileSync(`${OLD_DIR}/dump.rdb`, "utf8")).toBe("data");
        });
    });
});
