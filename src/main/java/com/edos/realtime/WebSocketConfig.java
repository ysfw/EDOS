package com.edos.realtime;

import com.edos.common.constants.ApiRoutes;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.standard.ServletServerContainerFactoryBean;

import java.util.List;
import java.util.concurrent.ThreadPoolExecutor;

@Configuration
@EnableWebSocket
@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)
public class WebSocketConfig implements WebSocketConfigurer {
    private final EdosWebSocketHandler handler;
    private final List<String> allowedOriginPatterns;

    public WebSocketConfig(EdosWebSocketHandler handler,
                           @Value("${app.cors.allowed-origin-patterns}") List<String> allowedOriginPatterns) {
        this.handler = handler;
        this.allowedOriginPatterns = allowedOriginPatterns;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, ApiRoutes.WS_ENDPOINT)
                .setAllowedOriginPatterns(allowedOriginPatterns.toArray(String[]::new));
    }

    @Bean
    public ServletServerContainerFactoryBean webSocketContainer() {
        var container = new ServletServerContainerFactoryBean();
        container.setMaxTextMessageBufferSize(4096);
        container.setMaxBinaryMessageBufferSize(4096);
        return container;
    }

    @Bean
    public static ThreadPoolTaskExecutor adminOutboundExecutor() {
        return executor(1, "edos-admin-ws-");
    }

    @Bean
    public static ThreadPoolTaskExecutor operatorHydrationExecutor(
            @Value("${app.ws.hydration-threads:8}") int threads,
            @Value("${app.ws.hydration-queue-capacity:2048}") int queueCapacity) {
        var executor = executor(threads, "edos-hydration-");
        executor.setQueueCapacity(queueCapacity);
        executor.setRejectedExecutionHandler(new ThreadPoolExecutor.AbortPolicy());
        return executor;
    }

    @Bean
    public static ThreadPoolTaskExecutor pingExecutor() {
        var executor = executor(4, "edos-ws-ping-");
        executor.setWaitForTasksToCompleteOnShutdown(true);
        executor.setAwaitTerminationSeconds(15);
        return executor;
    }

    private static ThreadPoolTaskExecutor executor(int threads, String prefix) {
        var executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(threads);
        executor.setMaxPoolSize(threads);
        executor.setThreadNamePrefix(prefix);
        return executor;
    }
}
