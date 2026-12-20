package com.edos.common;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;

@Configuration
public class AsyncConfig {

    @Bean
    public ThreadPoolTaskExecutor dispatchDrainExecutor(
            @Value("${app.dispatch.worker-threads:3}") int workerThreads) {
        if (workerThreads < 1 || workerThreads > 3) {
            throw new IllegalArgumentException("app.dispatch.worker-threads must be between 1 and 3");
        }
        var executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(workerThreads);
        executor.setMaxPoolSize(workerThreads);
        executor.setQueueCapacity(workerThreads);
        executor.setThreadNamePrefix("edos-dispatch-");
        executor.setWaitForTasksToCompleteOnShutdown(true);
        return executor;
    }
}
