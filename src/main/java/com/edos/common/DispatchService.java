package com.edos.common;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

@Slf4j
@Service
@RequiredArgsConstructor
public class DispatchService {

    private final JdbcTemplate jdbc;

    @Scheduled(fixedDelayString = "${app.dispatch.fallback-ms:5000}")
    public void sweepPending() {
        dispatchNext();
    }

    // Primary write already committed; retry once on transient lock contention so caller never gets a false 500
    public void dispatchNext() {
        try {
            jdbc.query("CALL sp_dispatch_next()", (rs, rowNum) -> null);
        } catch (TransientDataAccessException first) {
            try {
                jdbc.query("CALL sp_dispatch_next()", (rs, rowNum) -> null);
            } catch (TransientDataAccessException retry) {
                log.warn("sp_dispatch_next skipped after transient lock contention: {}", retry.getMessage());
            }
        }
    }
}
